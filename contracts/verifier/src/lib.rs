//! Reads a zkTLS payment claim for any other contract: a shop, a subscription, a lender.
//!
//! The escrow in `contracts/ramp` does this for itself. This is the same check with nothing else around it: no admin, no
//! storage, no token. The caller says whom it trusts and how to read the claim (`Rules`), and gets back what the
//! attestors signed (`Payment`).
//!
//! What the caller still has to do, because only it knows its own orders:
//! 1. compare `payee_hash`, `amount`, `currency` and `paid_at` with what it is owed;
//! 2. compare `message` with its own order number, or a proof made for someone else's order will pass;
//! 3. remember `id` and refuse it next time, or one payment will pay twice. Each contract keeps its own list, so give each
//!    one a payment account of its own: two contracts paid through one account would both accept the same payment.
//!
//! `contracts/pass` is a whole example.
#![no_std]
use soroban_sdk::{contract, contracterror, contractimpl, contracttype, panic_with_error, Bytes, BytesN, Env, Vec};

// ponytail: the escrow's own parser, compiled in from its file. A shared crate would change the escrow's build, whose hash is attested
#[allow(dead_code)]
#[path = "../../ramp/src/proof.rs"]
mod proof;

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq)]
#[repr(u32)]
pub enum Error {
    /// A signature is not from one of `attestors`: the claim was edited, or signed by someone you do not trust.
    UnknownAttestor = 1,
    /// Fewer distinct attestors signed than `threshold`, or `threshold` is 0.
    TooFewAttestors = 2,
    /// The claim was made with another recipe, for example one that reads the attacker's own site.
    WrongProvider = 3,
    /// A field named in `Rules` is missing, repeated or unreadable.
    MissingField = 4,
    FieldTooLarge = 5,
}

/// A Reclaim claim, in the shape the escrow takes too.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Proof {
    pub provider: Bytes,
    pub parameters: Bytes,
    /// Canonical JSON, exactly as signed.
    pub context: Bytes,
    /// Claim owner, 0x-hex.
    pub owner: Bytes,
    pub timestamp_s: u32,
    pub epoch: u32,
    /// r || s || v, one per attestor.
    pub signatures: Vec<BytesN<65>>,
}

/// Whom to trust, and what the recipe calls each field.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Rules {
    pub provider_hash: Bytes,
    pub attestors: Vec<BytesN<20>>,
    /// Distinct attestors that must have signed; at least 1.
    pub threshold: u32,
    pub amount_key: Bytes,
    pub payee_key: Bytes,
    pub payment_id_key: Bytes,
    pub currency_key: Bytes,
    pub time_key: Bytes,
    /// Decimals `amount` is returned in: 2 for cents. More digits than that are cut off, not rounded.
    pub decimals: u32,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Payment {
    pub amount: i128,
    pub currency: Bytes,
    /// keccak256 of the payee as the payment app writes it.
    pub payee_hash: BytesN<32>,
    /// keccak256(payee_hash | payment id): store it, and refuse it a second time.
    pub id: BytesN<32>,
    /// Unix seconds.
    pub paid_at: u64,
    /// What the payer had signed into the claim: your order number.
    pub message: Bytes,
}

fn copy<'a>(env: &Env, b: &Bytes, buf: &'a mut [u8; proof::MAX_FIELD]) -> &'a [u8] {
    let n = b.len() as usize;
    if n > proof::MAX_FIELD {
        panic_with_error!(env, Error::FieldTooLarge);
    }
    b.copy_into_slice(&mut buf[..n]);
    &buf[..n]
}

fn need<T>(env: &Env, v: Option<T>) -> T {
    v.unwrap_or_else(|| panic_with_error!(env, Error::MissingField))
}

fn param<'a>(env: &Env, ctx: &'a [u8], key: &Bytes) -> &'a [u8] {
    let mut k = [0u8; 64];
    let n = key.len() as usize;
    if n > k.len() {
        panic_with_error!(env, Error::FieldTooLarge);
    }
    key.copy_into_slice(&mut k[..n]);
    need(env, proof::json_param(ctx, &k[..n]))
}

/// How many distinct trusted attestors signed `p`; a signature from anyone else fails the claim.
fn signers(env: &Env, p: &Proof, trusted: &Vec<BytesN<20>>) -> u32 {
    let mut pre = p.provider.clone();
    pre.push_back(b'\n');
    pre.append(&p.parameters);
    pre.push_back(b'\n');
    pre.append(&p.context);
    let identifier = env.crypto().keccak256(&pre).to_array();
    let mut owner = [0u8; proof::MAX_FIELD];
    let owner = copy(env, &p.owner, &mut owner);
    let mut payload = [0u8; 512];
    let n = proof::eip191_payload(&identifier, owner, p.timestamp_s, p.epoch, &mut payload)
        .unwrap_or_else(|| panic_with_error!(env, Error::FieldTooLarge));
    let digest = env.crypto().keccak256(&Bytes::from_slice(env, &payload[..n]));
    let mut seen: Vec<BytesN<20>> = Vec::new(env);
    for s in p.signatures.iter() {
        let s = s.to_array();
        let mut rs = [0u8; 64];
        rs.copy_from_slice(&s[..64]);
        let v = s[64] as u32;
        let key = env.crypto().secp256k1_recover(&digest, &BytesN::from_array(env, &rs), if v >= 27 { v - 27 } else { v }).to_array();
        // Ethereum address: the last 20 bytes of keccak256 of the public key without its 0x04
        let h = env.crypto().keccak256(&Bytes::from_slice(env, &key[1..])).to_array();
        let mut a = [0u8; 20];
        a.copy_from_slice(&h[12..]);
        let a = BytesN::from_array(env, &a);
        if !trusted.contains(&a) {
            panic_with_error!(env, Error::UnknownAttestor);
        }
        if !seen.contains(&a) {
            seen.push_back(a);
        }
    }
    seen.len()
}

#[contract]
pub struct Verifier;

#[contractimpl]
impl Verifier {
    /// What `proof` says was paid, or an error. Reads and writes nothing, so it can be simulated for free.
    pub fn read(env: Env, proof: Proof, rules: Rules) -> Payment {
        // 0 would accept a claim nobody signed
        if rules.threshold == 0 || signers(&env, &proof, &rules.attestors) < rules.threshold {
            panic_with_error!(&env, Error::TooFewAttestors);
        }
        let mut buf = [0u8; proof::MAX_FIELD];
        let ctx = copy(&env, &proof.context, &mut buf);
        let bytes = |b: &[u8]| Bytes::from_slice(&env, b);
        if bytes(need(&env, proof::json_str(ctx, b"providerHash"))) != rules.provider_hash {
            panic_with_error!(&env, Error::WrongProvider);
        }
        let t = param(&env, ctx, &rules.time_key);
        let paid_at = match proof::parse_decimal(t, 0) {
            // some apps give milliseconds
            Some(t) if t > 100_000_000_000 => need(&env, u64::try_from(t / 1000).ok()),
            Some(t) => need(&env, u64::try_from(t).ok()),
            None => need(&env, proof::parse_iso8601(t)),
        };
        let payee_hash = env.crypto().keccak256(&bytes(param(&env, ctx, &rules.payee_key))).to_bytes();
        let mut id = Bytes::from_array(&env, &payee_hash.to_array());
        id.push_back(b'|');
        id.extend_from_slice(param(&env, ctx, &rules.payment_id_key));
        Payment {
            amount: need(&env, proof::parse_decimal(param(&env, ctx, &rules.amount_key), rules.decimals)),
            currency: bytes(param(&env, ctx, &rules.currency_key)),
            id: env.crypto().keccak256(&id).to_bytes(),
            payee_hash,
            paid_at,
            message: bytes(need(&env, proof::json_str(ctx, b"contextMessage"))),
        }
    }
}

#[cfg(test)]
mod test;

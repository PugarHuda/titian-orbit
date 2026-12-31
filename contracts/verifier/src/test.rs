extern crate std;
use super::*;
use soroban_sdk::vec;

/// Order 38's PayPal sandbox payment of 2.00 USD, signed by Reclaim's public attestor: no key of ours is involved.
const PAYPAL: &str = include_str!("../../../docs/paypal-proof-38.json");

fn unhex<const N: usize>(s: &str) -> [u8; N] {
    let s = s.trim_start_matches("0x");
    core::array::from_fn(|i| u8::from_str_radix(&s[2 * i..2 * i + 2], 16).unwrap())
}

fn paypal(env: &Env) -> (Proof, Rules) {
    let j: serde_json::Value = serde_json::from_str(PAYPAL).unwrap();
    let c = &j["claim"];
    let b = |s: &str| Bytes::from_slice(env, s.as_bytes());
    let context = c["context"].as_str().unwrap();
    let hash = context.split(r#""providerHash":""#).nth(1).unwrap().split('"').next().unwrap();
    (
        Proof {
            provider: b(c["provider"].as_str().unwrap()),
            parameters: b(c["parameters"].as_str().unwrap()),
            context: b(context),
            owner: b(c["owner"].as_str().unwrap()),
            timestamp_s: c["timestampS"].as_u64().unwrap() as u32,
            epoch: c["epoch"].as_u64().unwrap() as u32,
            signatures: vec![env, BytesN::from_array(env, &unhex(j["signature"].as_str().unwrap()))],
        },
        Rules {
            provider_hash: b(hash),
            attestors: vec![env, BytesN::from_array(env, &unhex(j["attestor"].as_str().unwrap()))],
            threshold: 1,
            amount_key: b("amount"),
            payee_key: b("payee"),
            payment_id_key: b("paymentId"),
            currency_key: b("currency"),
            time_key: b("paidAt"),
            decimals: 2,
        },
    )
}

fn refused(env: &Env, p: &Proof, r: &Rules) -> u32 {
    let c = VerifierClient::new(env, &env.register(Verifier, ()));
    match c.try_read(p, r) {
        Err(Ok(e)) => Error::try_from(e).unwrap() as u32,
        other => panic!("expected a refusal, got {other:?}"),
    }
}

#[test]
fn reads_a_real_paypal_payment() {
    let env = Env::default();
    let (p, r) = paypal(&env);
    let paid = VerifierClient::new(&env, &env.register(Verifier, ())).read(&p, &r);
    let hash = |b: &[u8]| env.crypto().keccak256(&Bytes::from_slice(&env, b)).to_bytes();
    let payee_hash = hash(b"sb-3r5va54676617@business.example.com");
    let id = [&payee_hash.to_array()[..], b"|5KA25294KP0000708"].concat();
    assert_eq!(paid, Payment {
        amount: 200,
        currency: Bytes::from_slice(&env, b"USD"),
        payee_hash,
        id: hash(&id),
        paid_at: proof::parse_iso8601(b"2026-12-22T02:54:28.000Z").unwrap(),
        message: Bytes::from_slice(&env, b"38"),
    });
}

#[test]
fn refuses_what_the_attestors_did_not_sign() {
    let env = Env::default();
    let (p, r) = paypal(&env);
    let text = |b: &Bytes| { let mut v = std::vec![0u8; b.len() as usize]; b.copy_into_slice(&mut v); std::string::String::from_utf8(v).unwrap() };

    let context = text(&p.context);
    let more = context.replace(r#""amount":"2""#, r#""amount":"9""#);
    assert_ne!(more, context);
    let edited = Proof { context: Bytes::from_slice(&env, more.as_bytes()), ..p.clone() };
    assert_eq!(refused(&env, &edited, &r), Error::UnknownAttestor as u32, "an edited amount");
    assert_eq!(refused(&env, &Proof { timestamp_s: p.timestamp_s + 1, ..p.clone() }, &r), Error::UnknownAttestor as u32);

    let stranger = Rules { attestors: vec![&env, BytesN::from_array(&env, &[7; 20])], ..r.clone() };
    assert_eq!(refused(&env, &p, &stranger), Error::UnknownAttestor as u32, "an attestor the caller does not trust");
}

#[test]
fn counts_attestors_not_signatures() {
    let env = Env::default();
    let (p, r) = paypal(&env);
    let few = Error::TooFewAttestors as u32;
    assert_eq!(refused(&env, &Proof { signatures: vec![&env], ..p.clone() }, &r), few, "nobody signed");
    let zero = Rules { threshold: 0, ..r.clone() };
    assert_eq!(refused(&env, &Proof { signatures: vec![&env], ..p.clone() }, &zero), few, "a threshold of 0 is not a free pass");
    let s = p.signatures.get(0).unwrap();
    assert_eq!(refused(&env, &Proof { signatures: vec![&env, s.clone(), s], ..p }, &Rules { threshold: 2, ..r }), few, "one signer twice");
}

#[test]
fn refuses_another_recipe_and_missing_fields() {
    let env = Env::default();
    let (p, r) = paypal(&env);
    let b = |s: &[u8]| Bytes::from_slice(&env, s);
    assert_eq!(refused(&env, &p, &Rules { provider_hash: b(b"0x00"), ..r.clone() }), Error::WrongProvider as u32);
    // a field outside what the recipe extracted is not a payment field, even if the claim carries it
    assert_eq!(refused(&env, &p, &Rules { payee_key: b(b"contextMessage"), ..r.clone() }), Error::MissingField as u32);
    assert_eq!(refused(&env, &p, &Rules { amount_key: b(b"currency"), ..r }), Error::MissingField as u32);
}

extern crate std;
use super::*;
use k256::ecdsa::SigningKey;
use sha3::{Digest, Keccak256};
use soroban_sdk::{testutils::{Address as _, Ledger}, vec};
use std::{format, string::String};

const START: u64 = 1_800_000_000;
const CLUB: &str = "club@example.com";

fn keccak(b: &[u8]) -> [u8; 32] {
    Keccak256::digest(b).into()
}
fn hex(b: &[u8]) -> String {
    b.iter().map(|x| format!("{x:02x}")).collect()
}
fn key(n: u8) -> SigningKey {
    SigningKey::from_slice(&[n; 32]).unwrap()
}

/// A claim as an attestor signs it, here with a test key.
fn sign(env: &Env, sk: &SigningKey, context: &str) -> Proof {
    let id = keccak(format!("http\n{{}}\n{context}").as_bytes());
    let msg = format!("0x{}\n0xabc\n{START}\n1", hex(&id));
    let (sig, rec) = sk.sign_prehash_recoverable(&keccak(format!("\x19Ethereum Signed Message:\n{}{msg}", msg.len()).as_bytes())).unwrap();
    let mut s = [0u8; 65];
    s[..64].copy_from_slice(&sig.to_bytes());
    s[64] = 27 + rec.to_byte();
    let b = |x: &str| Bytes::from_slice(env, x.as_bytes());
    Proof { provider: b("http"), parameters: b("{}"), context: b(context), owner: b("0xabc"), timestamp_s: START as u32, epoch: 1, signatures: vec![env, BytesN::from_array(env, &s)] }
}

fn strkey(a: &Address) -> String {
    let (s, mut b) = (a.to_string(), [0u8; 56]);
    s.copy_into_slice(&mut b);
    String::from_utf8(b.to_vec()).unwrap()
}

struct T {
    env: Env,
    pass: PassClient<'static>,
    member: Address,
}

fn setup() -> T {
    let env = Env::default();
    env.ledger().set_timestamp(START);
    let b = |x: &str| Bytes::from_slice(&env, x.as_bytes());
    let attestor: [u8; 20] = keccak(&key(7).verifying_key().to_encoded_point(false).as_bytes()[1..])[12..].try_into().unwrap();
    let rules = Rules {
        provider_hash: b("0xabcd"),
        attestors: vec![&env, BytesN::from_array(&env, &attestor)],
        threshold: 1,
        amount_key: b("amount"),
        payee_key: b("payee"),
        payment_id_key: b("paymentId"),
        currency_key: b("currency"),
        time_key: b("paidAt"),
        decimals: 2,
    };
    // the verifier's real code, as deployed
    let club = Club { verifier: env.register(verifier::WASM, ()), rules, payee_hash: BytesN::from_array(&env, &keccak(CLUB.as_bytes())), currency: b("USD"), price: 200 };
    let pass = PassClient::new(&env, &env.register(Pass, (club,)));
    let member = Address::generate(&env);
    T { env, pass, member }
}

impl T {
    fn message(&self, who: &Address) -> String {
        let m = self.pass.message(who);
        let mut v = std::vec![0; m.len() as usize];
        m.copy_into_slice(&mut v);
        String::from_utf8(v).unwrap()
    }
    fn proof(&self, amount: &str, currency: &str, payee: &str, id: &str, paid_at: u64, message: &str) -> Proof {
        sign(&self.env, &key(7), &format!(r#"{{"contextAddress":"0x0","contextMessage":"{message}","extractedParameters":{{"amount":"{amount}","currency":"{currency}","paidAt":"{paid_at}","payee":"{payee}","paymentId":"{id}"}},"providerHash":"0xabcd"}}"#))
    }
    fn good(&self, id: &str) -> Proof {
        self.proof("2.00", "USD", CLUB, id, START + 60, &self.message(&self.member))
    }
    fn refused(&self, p: &Proof) -> Error {
        let e = self.pass.try_join(&self.member, p).unwrap_err().unwrap();
        assert_eq!(self.pass.until(&self.member), 0);
        e.try_into().unwrap()
    }
}

#[test]
fn a_payment_buys_a_month_and_the_next_one_adds_to_it() {
    let t = setup();
    assert_eq!(t.pass.until(&t.member), 0);
    assert_eq!(t.pass.join(&t.member, &t.good("A1")), START + PERIOD);
    t.env.ledger().set_timestamp(START + 86_400);
    assert_eq!(t.pass.join(&t.member, &t.good("A2")), START + 2 * PERIOD, "renewed early: no day is lost");
    t.env.ledger().set_timestamp(START + 3 * PERIOD);
    assert_eq!(t.pass.join(&t.member, &t.good("A3")), START + 4 * PERIOD, "after a gap it starts from now");
}

#[test]
fn a_payment_counts_once() {
    let t = setup();
    t.pass.join(&t.member, &t.good("A1"));
    let again = t.pass.try_join(&t.member, &t.good("A1")).unwrap_err().unwrap();
    assert_eq!(Error::try_from(again).unwrap(), Error::AlreadyUsed);
    // nor for a second member, with a second claim about the same payment
    let friend = Address::generate(&t.env);
    let twice = t.proof("2.00", "USD", CLUB, "A1", START + 60, &t.message(&friend));
    assert_eq!(Error::try_from(t.pass.try_join(&friend, &twice).unwrap_err().unwrap()).unwrap(), Error::AlreadyUsed);
}

#[test]
fn refuses_what_does_not_pay_for_this_pass() {
    let t = setup();
    let mine = t.message(&t.member);
    let p = |amount, currency, payee, at, message: &str| t.proof(amount, currency, payee, "B1", at, message);
    let later = START + 60;
    assert_eq!(t.refused(&p("1.99", "USD", CLUB, later, &mine)), Error::TooLittle);
    assert_eq!(t.refused(&p("2.00", "IDR", CLUB, later, &mine)), Error::WrongCurrency);
    assert_eq!(t.refused(&p("2.00", "USD", "me@example.com", later, &mine)), Error::WrongPayee);
    assert_eq!(t.refused(&p("2.00", "USD", CLUB, START - 1, &mine)), Error::TooOld);
    assert_eq!(t.refused(&p("2.00", "USD", CLUB, later, &t.message(&Address::generate(&t.env)))), Error::WrongMember);
    // a proof made for a Titian order, or for the same member of another club
    assert_eq!(t.refused(&p("2.00", "USD", CLUB, later, "79")), Error::WrongMember);
    let other = PassClient::new(&t.env, &t.env.register(Pass, (t.pass.club(),)));
    assert_ne!(other.address, t.pass.address);
    assert_eq!(t.refused(&p("2.00", "USD", CLUB, later, &mine.replace(&strkey(&t.pass.address), &strkey(&other.address)))), Error::WrongMember);
}

#[test]
fn an_unsigned_or_edited_proof_never_gets_past_the_verifier() {
    let t = setup();
    let good = t.good("C1");
    let context = |p: &Proof| { let mut v = std::vec![0; p.context.len() as usize]; p.context.copy_into_slice(&mut v); String::from_utf8(v).unwrap() };
    let forged = sign(&t.env, &key(9), &context(&good));
    let edited = Proof { context: Bytes::from_slice(&t.env, context(&good).replace("C1", "C2").as_bytes()), ..good.clone() };
    let unsigned = Proof { signatures: vec![&t.env], ..good.clone() };
    for p in [forged, edited, unsigned] {
        assert!(t.pass.try_join(&t.member, &p).is_err());
        assert_eq!(t.pass.until(&t.member), 0);
    }
    t.pass.join(&t.member, &good); // the same proof, untouched, is fine
}

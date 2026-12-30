extern crate std;
use std::format;
use std::string::String;

use crate::harness::*;
use crate::oracle::{Asset, PriceData};
use crate::*;
use k256::ecdsa::SigningKey;
use soroban_sdk::testutils::{Address as _, Ledger};
use soroban_sdk::{contract, contractimpl, symbol_short, token::StellarAssetClient, vec};

// ---- mock Reflector forex feed, 14 decimals ----
// EUR: the recent records average 1.08 USD, but the very last one is a 5.00 outlier. Offers
// priced off 1.08 must pass, which proves the band uses the average, not the last tick.
// GBP: no history, so the band falls back to lastprice (1.25).
#[contract]
struct MockOracle;
#[contractimpl]
impl MockOracle {
    pub fn lastprice(env: Env, asset: Asset) -> Option<PriceData> {
        let ts = env.ledger().timestamp();
        match asset {
            Asset::Other(s) if s == symbol_short!("EUR") => Some(PriceData { price: 500_000_000_000_000, timestamp: ts }),
            Asset::Other(s) if s == symbol_short!("GBP") => Some(PriceData { price: 125_000_000_000_000, timestamp: ts }),
            // JPY: a feed that stopped at setup time, so it goes stale 3 days after it
            Asset::Other(s) if s == symbol_short!("JPY") => Some(PriceData { price: 1_000_000_000_000, timestamp: 1_800_000_000 - 3 * 86_400 + 60 }),
            _ => None,
        }
    }
    pub fn prices(env: Env, asset: Asset, records: u32) -> Option<Vec<PriceData>> {
        match asset {
            Asset::Other(s) if s == symbol_short!("EUR") => {
                let mut v = Vec::new(&env);
                let now = env.ledger().timestamp();
                for k in 0..records.min(4) {
                    v.push_back(PriceData { price: 108_000_000_000_000, timestamp: now - 300 * k as u64 });
                }
                Some(v)
            }
            // CHF: 2.00 for the 10 minutes before the last minute, 1.00 for the last minute.
            // Time-weighted that is (60*1 + 600*2)/660 USD; a plain average would say 1.50.
            Asset::Other(s) if s == symbol_short!("CHF") => {
                let now = env.ledger().timestamp();
                Some(vec![
                    &env,
                    PriceData { price: 100_000_000_000_000, timestamp: now - 60 },
                    PriceData { price: 200_000_000_000_000, timestamp: now - 660 },
                ])
            }
            _ => None,
        }
    }
    pub fn decimals(_env: Env) -> u32 {
        14
    }
}

struct T {
    env: Env,
    ramp: RampClient<'static>,
    usdc: token::Client<'static>,
    admin: Address,
    seller: Address,
    buyer: Address,
    sk: SigningKey,
}

// ---- commit-reveal voting: jurors commit sealed votes, then reveal them together ----
std::thread_local! {
    static SEALED: core::cell::RefCell<std::vec::Vec<(Address, u64, bool, BytesN<32>)>> = core::cell::RefCell::new(std::vec::Vec::new());
}

/// A juror commits a sealed vote; `reveal` opens it later.
fn vote(t: &T, a: &Address, i: u64, to_buyer: bool) {
    let n = SEALED.with(|s| s.borrow().len()) as u8;
    let salt = BytesN::from_array(&t.env, &[n.wrapping_add(7); 32]);
    let c = t.ramp.vote_commitment(a, &i, &to_buyer, &salt);
    t.ramp.commit_vote(a, &i, &c);
    SEALED.with(|s| s.borrow_mut().push((a.clone(), i, to_buyer, salt)));
}

/// Opens the reveal phase (by waiting out the commit window if some juror never committed)
/// and reveals every sealed vote on this order, in commit order.
fn reveal(t: &T, i: u64) {
    let mine: std::vec::Vec<_> = SEALED.with(|s| s.borrow_mut().extract_if(.., |v| v.1 == i).collect());
    if (mine.len() as u32) < t.ramp.panel(&i).len() {
        t.env.ledger().set_timestamp(t.env.ledger().timestamp() + COMMIT_WINDOW);
    }
    for (a, _, b, salt) in mine {
        // a ruling reached by earlier reveals ends the round: later ones are refused, as on-chain
        let _ = t.ramp.try_reveal_vote(&a, &i, &b, &salt);
    }
}

fn setup() -> T {
    let env = Env::default();
    env.mock_all_auths();
    env.ledger().set_timestamp(1_800_000_000);
    let admin = Address::generate(&env);
    let seller = Address::generate(&env);
    let buyer = Address::generate(&env);
    let sac = env.register_stellar_asset_contract_v2(admin.clone());
    StellarAssetClient::new(&env, &sac.address()).mint(&seller, &(1_000 * USDC_UNIT));
    let oracle = env.register(MockOracle, ());
    let sk = SigningKey::from_slice(&[7u8; 32]).unwrap();
    let id = env.register(Ramp, (admin.clone(), sac.address(), oracle, 300u32, 3600u64, beacon_key(&env)));
    let ramp = RampClient::new(&env, &id);
    ramp.set_provider(&symbol_short!("wise"), &spec(&env, &[&sk], 1));
    let usdc = token::Client::new(&env, &sac.address());
    T { env, ramp, usdc, admin, seller, buyer, sk }
}

/// 25 bps protocol fee on `amount`.
fn net(amount: i128) -> i128 {
    amount - amount * 25 / 10_000
}

// fair EUR per USDC = 1/1.08 = 0.9259259; seller asks 0.93 (inside the 3% band)
const PRICE: i128 = 9_300_000;

fn offer(t: &T) -> u64 {
    offer_on(t, "wise")
}

fn open_terms() -> Terms {
    Terms { min_order: 0, max_order: 0, gate: None, premium_bps: None }
}

fn offer_on(t: &T, rail: &str) -> u64 {
    let sealed = Bytes::from_slice(&t.env, b"opaque-ciphertext");
    t.ramp.create_offer(&t.seller, &(100 * USDC_UNIT), &symbol_short!("EUR"), &PRICE, &Symbol::new(&t.env, rail), &payee_hash(&t.env, "seller-wise-42"), &sealed, &open_terms())
}

#[test]
fn happy_path_releases_usdc() {
    let t = setup();
    let o = offer(&t);
    let i = t.ramp.signal_intent(&t.buyer, &t.buyer, &o, &(10 * USDC_UNIT), &None, &None);
    assert_eq!(t.ramp.intent(&i).fiat_due, 930); // 10 USDC * 0.93 = 9.30 EUR
    let now = t.env.ledger().timestamp();
    let ctx = context(i, "9.30", "seller-wise-42", "EUR", "777", now * 1000);
    t.ramp.fulfill(&i, &sign(&t.env, &t.sk, &ctx, now as u32));
    assert_eq!(t.usdc.balance(&t.buyer), net(10 * USDC_UNIT));
    // fee_to = admin; 20% of the fee stays in the contract as the insurance pool
    let fee = 10 * USDC_UNIT - net(10 * USDC_UNIT);
    assert_eq!(t.usdc.balance(&t.admin), fee - fee / 5);
    assert_eq!(t.ramp.insurance(), fee / 5);
    let of = t.ramp.offer(&o);
    assert_eq!((of.available, of.locked), (90 * USDC_UNIT, 0));
    assert_eq!(t.ramp.reputation(&t.seller).fills, 1);
    assert_eq!(t.ramp.buyer_stats(&t.buyer).fills, 1);
    // the recipient id never sits on-chain in the clear
    assert_eq!(of.payee_hash, payee_hash(&t.env, "seller-wise-42"));
}

#[test]
fn sep24_status_tracks_intent() {
    let t = setup();
    let o = offer(&t);
    let r = BytesN::from_array(&t.env, &[1u8; 32]);
    let i = t.ramp.signal_intent(&t.buyer, &t.buyer, &o, &(10 * USDC_UNIT), &Some(r.clone()), &None);
    assert_eq!(t.ramp.sep24_status(&t.buyer, &r).unwrap().state, RefState::Pending);
    let other = Address::generate(&t.env);
    let dup = t.ramp.try_signal_intent(&t.buyer, &other, &o, &USDC_UNIT, &Some(r.clone()), &None);
    assert_eq!(dup.unwrap_err().unwrap().get_code(), Error::RefAlreadyUsed as u32);
    let now = t.env.ledger().timestamp();
    t.ramp.fulfill(&i, &sign(&t.env, &t.sk, &context(i, "9.30", "seller-wise-42", "EUR", "9", now * 1000), now as u32));
    assert_eq!(t.ramp.sep24_status(&t.buyer, &r).unwrap().state, RefState::Completed);
}

fn fulfill_err(t: &T, i: u64, ctx: &str) -> u32 {
    let now = t.env.ledger().timestamp() as u32;
    t.ramp.try_fulfill(&i, &sign(&t.env, &t.sk, ctx, now)).unwrap_err().unwrap().get_code()
}

#[test]
fn rejects_bad_claims() {
    let t = setup();
    let o = offer(&t);
    let i = t.ramp.signal_intent(&t.buyer, &t.buyer, &o, &(10 * USDC_UNIT), &None, &None);
    let ms = t.env.ledger().timestamp() * 1000;
    assert_eq!(fulfill_err(&t, i, &context(i, "9.29", "seller-wise-42", "EUR", "1", ms)), Error::AmountTooLow as u32);
    assert_eq!(fulfill_err(&t, i, &context(i, "9.30", "someone-else", "EUR", "1", ms)), Error::WrongRecipient as u32);
    assert_eq!(fulfill_err(&t, i, &context(i, "9.30", "seller-wise-42", "GBP", "1", ms)), Error::WrongCurrency as u32);
    assert_eq!(fulfill_err(&t, i, &context(i + 1, "9.30", "seller-wise-42", "EUR", "1", ms)), Error::WrongIntent as u32);
    assert_eq!(fulfill_err(&t, i, &context(i, "9.30", "seller-wise-42", "EUR", "1", ms - 3_600_000)), Error::PaymentBeforeIntent as u32);
}

#[test]
fn nested_lookalike_fields_cannot_shadow_the_real_ones() {
    // the claimant adds an object to the context that sorts before the real fields and
    // carries a large amount, a fresh payment id and the real provider hash: an attestor
    // signs whatever context it is given, so only the parser stands between this and a drain
    let t = setup();
    let o = offer(&t);
    let i = t.ramp.signal_intent(&t.buyer, &t.buyer, &o, &(10 * USDC_UNIT), &None, &None);
    let ms = t.env.ledger().timestamp() * 1000;
    let evil = format!(
        r#"{{"a":{{"contextMessage":"{i}","paymentId":"fresh","providerHash":"{PHASH}","targetAmount":"99999","targetCurrency":"EUR","targetRecipientId":"seller-wise-42","timestamp":"{ms}"}},"contextAddress":"0x0","contextMessage":"{i}","extractedParameters":{{"a":{{"targetAmount":"99999"}},"paymentId":"1","targetAmount":"0.01","targetCurrency":"EUR","targetRecipientId":"seller-wise-42","timestamp":"{ms}"}},"providerHash":"{PHASH}"}}"#
    );
    assert_eq!(fulfill_err(&t, i, &evil), Error::AmountTooLow as u32);
    // with the look-alikes only, nothing is found at all
    let only = format!(r#"{{"a":{{"contextMessage":"{i}","providerHash":"{PHASH}","targetAmount":"99999"}},"contextAddress":"0x0"}}"#);
    assert_eq!(fulfill_err(&t, i, &only), Error::MissingField as u32);
}

#[test]
fn rejects_tampered_or_foreign_signature() {
    let t = setup();
    let o = offer(&t);
    let i = t.ramp.signal_intent(&t.buyer, &t.buyer, &o, &(10 * USDC_UNIT), &None, &None);
    let now = t.env.ledger().timestamp();
    let good = context(i, "9.30", "seller-wise-42", "EUR", "1", now * 1000);
    // attestor signed 0.93 EUR; buyer edits the amount upward after signing
    let mut p = sign(&t.env, &t.sk, &context(i, "0.93", "seller-wise-42", "EUR", "1", now * 1000), now as u32);
    p.context = Bytes::from_slice(&t.env, good.as_bytes());
    assert!(t.ramp.try_fulfill(&i, &p).is_err());
    // a key that is not a registered attestor
    let rogue = SigningKey::from_slice(&[9u8; 32]).unwrap();
    let e = t.ramp.try_fulfill(&i, &sign(&t.env, &rogue, &good, now as u32)).unwrap_err().unwrap().get_code();
    assert_eq!(e, Error::UnknownAttestor as u32);
}

#[test]
fn payment_cannot_be_reused() {
    let t = setup();
    let o = offer(&t);
    let now = t.env.ledger().timestamp();
    let i1 = t.ramp.signal_intent(&t.buyer, &t.buyer, &o, &(10 * USDC_UNIT), &None, &None);
    t.ramp.fulfill(&i1, &sign(&t.env, &t.sk, &context(i1, "9.30", "seller-wise-42", "EUR", "555", now * 1000), now as u32));
    // the recipient's slot frees up once the first intent settles
    let i2 = t.ramp.signal_intent(&t.buyer, &t.buyer, &o, &(10 * USDC_UNIT), &None, &None);
    assert_eq!(fulfill_err(&t, i2, &context(i2, "9.30", "seller-wise-42", "EUR", "555", now * 1000)), Error::PaymentAlreadyUsed as u32);
}

#[test]
fn one_open_intent_per_recipient() {
    let t = setup();
    let o = offer(&t);
    let i = t.ramp.signal_intent(&t.buyer, &t.buyer, &o, &USDC_UNIT, &None, &None);
    let r = t.ramp.try_signal_intent(&t.buyer, &t.buyer, &o, &USDC_UNIT, &None, &None);
    assert_eq!(r.unwrap_err().unwrap().get_code(), Error::RecipientBusy as u32);
    assert_eq!(t.ramp.open_intent(&t.buyer, &t.buyer), Some(i));
    // a stranger's intent naming the same recipient does not block the recipient's own caller
    let stranger = Address::generate(&t.env);
    let victim = Address::generate(&t.env);
    t.ramp.signal_intent(&stranger, &victim, &o, &USDC_UNIT, &None, &None);
    t.ramp.signal_intent(&t.buyer, &victim, &o, &USDC_UNIT, &None, &None);
    t.ramp.cancel_intent(&i);
    t.ramp.signal_intent(&t.buyer, &t.buyer, &o, &USDC_UNIT, &None, &None);
}

#[test]
fn sep24_refs_are_namespaced_by_caller() {
    let t = setup();
    let o = offer(&t);
    let r = BytesN::from_array(&t.env, &[7u8; 32]);
    let attacker = Address::generate(&t.env);
    t.ramp.signal_intent(&attacker, &attacker, &o, &USDC_UNIT, &Some(r.clone()), &None);
    // the anchor's own ref is unaffected by someone else using the same bytes first
    assert!(t.ramp.sep24_status(&t.buyer, &r).is_none());
    t.ramp.signal_intent(&t.buyer, &t.buyer, &o, &USDC_UNIT, &Some(r.clone()), &None);
    assert_eq!(t.ramp.sep24_status(&t.buyer, &r).unwrap().state, RefState::Pending);
}

#[test]
fn price_band_enforced() {
    let t = setup();
    let h = payee_hash(&t.env, "x");
    let b = Bytes::new(&t.env);
    let w = symbol_short!("wise");
    let r = t.ramp.try_create_offer(&t.seller, &USDC_UNIT, &symbol_short!("EUR"), &10_000_000, &w, &h, &b, &open_terms());
    assert_eq!(r.unwrap_err().unwrap().get_code(), Error::PriceOutOfBand as u32); // 1.00 vs fair 0.926 = 8% off
    let r = t.ramp.try_create_offer(&t.seller, &USDC_UNIT, &symbol_short!("IDR"), &PRICE, &w, &h, &b, &open_terms());
    assert_eq!(r.unwrap_err().unwrap().get_code(), Error::NoOraclePrice as u32);
    // the average (1.08) is used, not the 5.00 last tick: fair = 0.9259 EUR per USDC
    assert_eq!(t.ramp.fair_price(&symbol_short!("EUR")), 9_259_259);
    // no history: falls back to lastprice, 1 / 1.25 = 0.8 GBP per USDC
    assert_eq!(t.ramp.fair_price(&symbol_short!("GBP")), 8_000_000);
}

#[test]
fn expiry_returns_liquidity() {
    let t = setup();
    let o = offer(&t);
    let i = t.ramp.signal_intent(&t.buyer, &t.buyer, &o, &(40 * USDC_UNIT), &None, &None);
    assert_eq!(t.ramp.try_withdraw(&o, &(80 * USDC_UNIT)).unwrap_err().unwrap().get_code(), Error::BadAmount as u32);
    t.env.ledger().set_timestamp(t.env.ledger().timestamp() + 3601);
    let now = t.env.ledger().timestamp();
    assert_eq!(fulfill_err(&t, i, &context(i, "37.20", "seller-wise-42", "EUR", "1", now * 1000)), Error::IntentExpired as u32);
    t.ramp.cancel_intent(&i);
    t.ramp.withdraw(&o, &(100 * USDC_UNIT));
    // the bond comes back when the offer is closed
    assert_eq!(t.usdc.balance(&t.seller), 995 * USDC_UNIT);
    t.ramp.close_offer(&o);
    assert_eq!(t.usdc.balance(&t.seller), 1_000 * USDC_UNIT);
}

/// Checks one proof signed by Reclaim's live attestor 0x2448…9072, then that changing `from` to
/// `to` in its context breaks it. Proves our on-chain digest matches what attestors actually sign.
fn check_real_proof(json: &str, from: &str, to: &str) {
    let env = Env::default();
    let j: serde_json::Value = serde_json::from_str(json).unwrap();
    let s = |k: &str| Bytes::from_slice(&env, j[k].as_str().unwrap().as_bytes());
    let sig_hex = j["signature"].as_str().unwrap().trim_start_matches("0x");
    let mut sig = [0u8; 65];
    for i in 0..65 {
        sig[i] = u8::from_str_radix(&sig_hex[i * 2..i * 2 + 2], 16).unwrap();
    }
    let mut p = Proof {
        provider: s("provider"),
        parameters: s("parameters"),
        context: s("context"),
        owner: s("owner"),
        timestamp_s: j["timestampS"].as_u64().unwrap() as u32,
        epoch: j["epoch"].as_u64().unwrap() as u32,
            signatures: vec![&env, BytesN::from_array(&env, &sig)],
    };
    let mut att = [0u8; 20];
    for i in 0..20 {
        att[i] = u8::from_str_radix(&"244897572368eadf65bfbc5aec98d8e5443a9072"[i * 2..i * 2 + 2], 16).unwrap();
    }
    let a = Address::generate(&env);
    let id = env.register(Ramp, (a.clone(), a.clone(), a, 300u32, 3600u64, beacon_key(&env)));
    let att = vec![&env, BytesN::from_array(&env, &att)];
    env.as_contract(&id, || crate::verify_claims(&env, &vec![&env, p.clone()], &att, 1));
    // one changed byte in the context must break it
    p.context = Bytes::from_slice(&env, j["context"].as_str().unwrap().replace(from, to).as_bytes());
    let r = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| env.as_contract(&id, || crate::verify_claims(&env, &vec![&env, p.clone()], &att, 1))));
    assert!(r.is_err());
}

#[test]
fn admin_cannot_swap_attestors_under_an_offer() {
    let t = setup();
    let o = offer(&t);
    let i = t.ramp.signal_intent(&t.buyer, &t.buyer, &o, &(10 * USDC_UNIT), &None, &None);
    // admin (or whoever steals its key) points the rail at their own attestor...
    let rogue = SigningKey::from_slice(&[9u8; 32]).unwrap();
    t.ramp.set_provider(&symbol_short!("wise"), &spec(&t.env, &[&rogue], 1));
    let now = t.env.ledger().timestamp();
    let ctx = context(i, "9.30", "seller-wise-42", "EUR", "1", now * 1000);
    // ...but the existing offer still trusts only the attestor it was created with
    let e = t.ramp.try_fulfill(&i, &sign(&t.env, &rogue, &ctx, now as u32)).unwrap_err().unwrap().get_code();
    assert_eq!(e, Error::UnknownAttestor as u32);
    t.ramp.fulfill(&i, &sign(&t.env, &t.sk, &ctx, now as u32));
}

#[test]
fn threshold_needs_distinct_attestors() {
    let t = setup();
    let a2 = SigningKey::from_slice(&[11u8; 32]).unwrap();
    t.ramp.set_provider(&symbol_short!("wise2"), &spec(&t.env, &[&t.sk, &a2], 2));
    let o = offer_on(&t, "wise2");
    let i = t.ramp.signal_intent(&t.buyer, &t.buyer, &o, &(10 * USDC_UNIT), &None, &None);
    let now = t.env.ledger().timestamp();
    let ctx = context(i, "9.30", "seller-wise-42", "EUR", "1", now * 1000);
    let one = t.ramp.try_fulfill(&i, &sign_by(&t.env, &[&t.sk], &ctx, now as u32));
    assert_eq!(one.unwrap_err().unwrap().get_code(), Error::UnknownAttestor as u32);
    let twice = t.ramp.try_fulfill(&i, &sign_by(&t.env, &[&t.sk, &t.sk], &ctx, now as u32));
    assert_eq!(twice.unwrap_err().unwrap().get_code(), Error::UnknownAttestor as u32);
    t.ramp.fulfill(&i, &sign_by(&t.env, &[&t.sk, &a2], &ctx, now as u32));
    assert_eq!(t.usdc.balance(&t.buyer), net(10 * USDC_UNIT));
}

#[test]
fn seller_can_release_by_hand() {
    let t = setup();
    let o = offer(&t);
    let i = t.ramp.signal_intent(&t.buyer, &t.buyer, &o, &(10 * USDC_UNIT), &None, &None);
    t.ramp.seller_release(&i);
    assert_eq!(t.usdc.balance(&t.buyer), net(10 * USDC_UNIT));
    assert_eq!(t.ramp.offer(&o).locked, 0);
}

#[test]
fn disputes_freeze_until_the_arbiter_decides() {
    let t = setup();
    let o = offer(&t);
    let i = t.ramp.signal_intent(&t.buyer, &t.buyer, &o, &(10 * USDC_UNIT), &None, &None);
    let stranger = Address::generate(&t.env);
    assert_eq!(t.ramp.try_dispute(&stranger, &i).unwrap_err().unwrap().get_code(), Error::NotParty as u32);
    assert_eq!(t.ramp.try_commit_vote(&t.admin, &i, &BytesN::from_array(&t.env, &[0; 32])).unwrap_err().unwrap().get_code(), Error::NotDisputed as u32);
    t.ramp.dispute(&t.buyer, &i);
    seat(&t.env, &t.ramp, i);
    // past expiry nobody can quietly cancel it
    t.env.ledger().set_timestamp(t.env.ledger().timestamp() + 7200);
    assert_eq!(t.ramp.try_cancel_intent(&i).unwrap_err().unwrap().get_code(), Error::Disputed as u32);
    vote(&t, &t.admin, i, false);
    reveal(&t, i);
    let of = t.ramp.offer(&o);
    assert_eq!((of.available, of.locked), (100 * USDC_UNIT, 0));

    // an arbiter that never rules: after the window, anyone returns it to the seller
    let i = t.ramp.signal_intent(&t.buyer, &t.buyer, &o, &(10 * USDC_UNIT), &None, &None);
    t.ramp.dispute(&t.buyer, &i);
    seat(&t.env, &t.ramp, i);
    let exp = t.env.ledger().timestamp() + 3600;
    t.env.ledger().set_timestamp(exp + 7 * 86_400);
    assert!(t.ramp.try_cancel_intent(&i).is_err());
    t.env.ledger().set_timestamp(exp + 7 * 86_400 + 1);
    t.ramp.cancel_intent(&i);
    assert_eq!(t.ramp.offer(&o).available, 100 * USDC_UNIT);

    // a late but valid proof also settles a dispute
    let i = t.ramp.signal_intent(&t.buyer, &t.buyer, &o, &(10 * USDC_UNIT), &None, &None);
    let created = t.env.ledger().timestamp();
    t.ramp.dispute(&t.seller, &i);
    seat(&t.env, &t.ramp, i);
    t.env.ledger().set_timestamp(created + 7200);
    let ctx = context(i, "9.30", "seller-wise-42", "EUR", "2", created * 1000);
    t.ramp.fulfill(&i, &sign(&t.env, &t.sk, &ctx, created as u32));
    assert_eq!(t.usdc.balance(&t.buyer), net(10 * USDC_UNIT));
}

#[test]
fn buyer_limits_grow_with_history() {
    let t = setup();
    let sealed = Bytes::from_slice(&t.env, b"x");
    let o = t.ramp.create_offer(&t.seller, &(500 * USDC_UNIT), &symbol_short!("EUR"), &PRICE, &symbol_short!("wise"), &payee_hash(&t.env, "seller-wise-42"), &sealed, &open_terms());
    assert_eq!(t.ramp.rail_limit(&t.buyer, &symbol_short!("wise")), 100 * USDC_UNIT);
    let r = t.ramp.try_signal_intent(&t.buyer, &t.buyer, &o, &(101 * USDC_UNIT), &None, &None);
    assert_eq!(r.unwrap_err().unwrap().get_code(), Error::OverLimit as u32);
    // a seller's manual release does not count: no farming limits with a sock-puppet buyer
    let i = t.ramp.signal_intent(&t.buyer, &t.buyer, &o, &USDC_UNIT, &None, &None);
    t.ramp.seller_release(&i);
    assert_eq!(t.ramp.rail_limit(&t.buyer, &symbol_short!("wise")), 100 * USDC_UNIT);
    // a proven purchase does
    let i = t.ramp.signal_intent(&t.buyer, &t.buyer, &o, &USDC_UNIT, &None, &None);
    let created = t.env.ledger().timestamp();
    let ctx = context(i, "0.93", "seller-wise-42", "EUR", "7", created * 1000);
    t.ramp.fulfill(&i, &sign(&t.env, &t.sk, &ctx, created as u32));
    assert_eq!(t.ramp.rail_limit(&t.buyer, &symbol_short!("wise")), 200 * USDC_UNIT);
    let r = t.ramp.try_set_policy(&101, &t.admin, &vec![&t.env, t.admin.clone()], &1, &500, &USDC_UNIT, &USDC_UNIT);
    assert_eq!(r.unwrap_err().unwrap().get_code(), Error::FeeTooHigh as u32);
}

// ---- property checks for the byte parsers the contract trusts ----

struct Lcg(u64);
impl Lcg {
    fn next(&mut self) -> u64 {
        self.0 = self.0.wrapping_mul(6364136223846793005).wrapping_add(1442695040888963407);
        self.0 >> 33
    }
}

#[test]
fn parse_decimal_roundtrips() {
    let mut r = Lcg(1);
    for _ in 0..5_000 {
        let int = (r.next() % 10_000_000_000) as i128;
        let frac = (r.next() % 100) as i128;
        let mut s = format!("{int}");
        if r.next() % 2 == 0 && s.len() > 3 {
            // thousands separators
            let b = s.as_bytes();
            let mut o = String::new();
            for (k, c) in b.iter().enumerate() {
                if k > 0 && (b.len() - k) % 3 == 0 {
                    o.push(',');
                }
                o.push(*c as char);
            }
            s = o;
        }
        let s = format!("{s}.{frac:02}");
        assert_eq!(crate::proof::parse_decimal(s.as_bytes(), 2), Some(int * 100 + frac), "{s}");
        // extra digits are truncated, never rounded up
        assert_eq!(crate::proof::parse_decimal(format!("{s}9").as_bytes(), 2), Some(int * 100 + frac));
    }
    // arbitrary bytes never panic
    for _ in 0..5_000 {
        let n = (r.next() % 12) as usize;
        let b: std::vec::Vec<u8> = (0..n).map(|_| b"0123456789.,-e x"[(r.next() % 16) as usize]).collect();
        let _ = crate::proof::parse_decimal(&b, 2);
    }
}

#[test]
fn json_str_matches_serde_or_refuses() {
    let mut r = Lcg(7);
    let alphabet = b"ab\"\\:,{}x1 ";
    for _ in 0..3_000 {
        let mut m = serde_json::Map::new();
        for k in 0..(1 + r.next() % 4) {
            let n = (r.next() % 10) as usize;
            let v: String = (0..n).map(|_| alphabet[(r.next() % alphabet.len() as u64) as usize] as char).collect();
            m.insert(format!("k{k}"), serde_json::Value::String(v));
        }
        let json = serde_json::to_string(&m).unwrap();
        for (k, v) in &m {
            let v = v.as_str().unwrap();
            let got = crate::proof::json_str(json.as_bytes(), k.as_bytes());
            if v.contains('"') || v.contains('\\') {
                assert_eq!(got, None, "{json}");
            } else {
                assert_eq!(got, Some(v.as_bytes()), "{json}");
            }
        }
    }
}

// ---- bond, panel, evidence, order rules, remittance, TWAP ----

#[test]
fn panel_votes_and_slashes_the_bond() {
    let t = setup();
    let (a1, a2, a3) = (Address::generate(&t.env), Address::generate(&t.env), Address::generate(&t.env));
    t.ramp.set_policy(&25, &t.admin, &vec![&t.env, a1.clone(), a2.clone(), a3.clone()], &2, &500, &(100 * USDC_UNIT), &(1_000 * USDC_UNIT));
    let o = offer(&t);
    assert_eq!(t.ramp.offer(&o).bond, 5 * USDC_UNIT);
    assert_eq!(t.usdc.balance(&t.seller), 895 * USDC_UNIT);
    let i = t.ramp.signal_intent(&t.buyer, &t.buyer, &o, &(10 * USDC_UNIT), &None, &None);
    t.ramp.dispute(&t.buyer, &i);
    seat(&t.env, &t.ramp, i);
    vote(&t, &a1, i, true);
    assert_eq!(t.ramp.try_commit_vote(&a1, &i, &BytesN::from_array(&t.env, &[0; 32])).unwrap_err().unwrap().get_code(), Error::AlreadyVoted as u32);
    assert_eq!(t.ramp.try_commit_vote(&t.admin, &i, &BytesN::from_array(&t.env, &[0; 32])).unwrap_err().unwrap().get_code(), Error::NotArbiter as u32);
    // sealed: a committed vote shows nowhere until reveals open
    assert_eq!(t.ramp.votes(&i).buyer.len(), 0);
    // one vote is not a ruling
    assert_eq!(t.usdc.balance(&t.buyer), 0);
    // a split panel waits; the second buyer vote decides
    vote(&t, &a3, i, false);
    vote(&t, &a2, i, true);
    reveal(&t, i);
    // the buyer gets the USDC plus 10% of it from the seller's bond
    assert_eq!(t.usdc.balance(&t.buyer), net(10 * USDC_UNIT) + USDC_UNIT);
    let of = t.ramp.offer(&o);
    assert_eq!((of.available, of.locked, of.bond), (90 * USDC_UNIT, 0, 4 * USDC_UNIT));
    assert_eq!(t.ramp.reputation(&t.seller).lost, 1);
    // the seller takes back the rest, bond included
    t.ramp.close_offer(&o);
    assert_eq!(t.usdc.balance(&t.seller), 989 * USDC_UNIT);
}

#[test]
fn close_offer_waits_for_open_intents() {
    let t = setup();
    let o = offer(&t);
    let i = t.ramp.signal_intent(&t.buyer, &t.buyer, &o, &USDC_UNIT, &None, &None);
    assert_eq!(t.ramp.try_close_offer(&o).unwrap_err().unwrap().get_code(), Error::OfferBusy as u32);
    t.ramp.cancel_intent(&i);
    t.ramp.close_offer(&o);
    assert_eq!(t.usdc.balance(&t.seller), 1_000 * USDC_UNIT);
}

#[test]
fn parties_can_attach_evidence() {
    let t = setup();
    let o = offer(&t);
    let i = t.ramp.signal_intent(&t.buyer, &t.buyer, &o, &USDC_UNIT, &None, &None);
    t.ramp.add_evidence(&t.buyer, &i, &Bytes::from_slice(&t.env, b"bank ref 8841, sha256 of receipt: 9f2c..."));
    t.ramp.add_evidence(&t.seller, &i, &Bytes::from_slice(&t.env, b"nothing arrived as of 14:05"));
    let stranger = Address::generate(&t.env);
    let r = t.ramp.try_add_evidence(&stranger, &i, &Bytes::from_slice(&t.env, b"x"));
    assert_eq!(r.unwrap_err().unwrap().get_code(), Error::NotParty as u32);
    let long = Bytes::from_slice(&t.env, &[b'a'; 513]);
    assert_eq!(t.ramp.try_add_evidence(&t.buyer, &i, &long).unwrap_err().unwrap().get_code(), Error::FieldTooLarge as u32);
    let ev = t.ramp.evidence(&i);
    assert_eq!((ev.len(), ev.get(1).unwrap().by), (2, t.seller.clone()));
    // the seller cannot use up the buyer's slots
    for _ in 0..3 {
        t.ramp.add_evidence(&t.seller, &i, &Bytes::from_slice(&t.env, b"more"));
    }
    let r = t.ramp.try_add_evidence(&t.seller, &i, &Bytes::from_slice(&t.env, b"more"));
    assert_eq!(r.unwrap_err().unwrap().get_code(), Error::FieldTooLarge as u32);
    t.ramp.add_evidence(&t.buyer, &i, &Bytes::from_slice(&t.env, b"still heard"));
}

#[test]
fn offer_rules_size_and_gate() {
    let t = setup();
    let gate = Address::generate(&t.env);
    let terms = Terms { min_order: 5 * USDC_UNIT, max_order: 20 * USDC_UNIT, gate: Some(gate.clone()), premium_bps: None };
    let sealed = Bytes::from_slice(&t.env, b"x");
    let o = t.ramp.create_offer(&t.seller, &(100 * USDC_UNIT), &symbol_short!("EUR"), &PRICE, &symbol_short!("wise"), &payee_hash(&t.env, "p"), &sealed, &terms);
    for a in [USDC_UNIT, 21 * USDC_UNIT] {
        let r = t.ramp.try_signal_intent(&t.buyer, &t.buyer, &o, &a, &None, &None);
        assert_eq!(r.unwrap_err().unwrap().get_code(), Error::OrderSize as u32);
    }
    t.ramp.signal_intent(&t.buyer, &t.buyer, &o, &(5 * USDC_UNIT), &None, &None);
    // the gate had to co-sign
    assert!(t.env.auths().iter().any(|(a, _)| *a == gate));
    let bad = Terms { min_order: 10, max_order: 5, gate: None, premium_bps: None };
    let r = t.ramp.try_create_offer(&t.seller, &USDC_UNIT, &symbol_short!("EUR"), &PRICE, &symbol_short!("wise"), &payee_hash(&t.env, "p"), &sealed, &bad);
    assert_eq!(r.unwrap_err().unwrap().get_code(), Error::BadAmount as u32);
}

#[test]
fn a_proven_remittance_settles_even_when_the_oracle_goes_stale() {
    let t = setup();
    let o = offer(&t);
    let family = Address::generate(&t.env);
    let onward = Onward { currency: symbol_short!("JPY"), provider: symbol_short!("wise"), payee_hash: payee_hash(&t.env, "jp-acct"), payee_box: Bytes::from_slice(&t.env, b"sealed") };
    let i = t.ramp.signal_intent(&t.buyer, &family, &o, &(10 * USDC_UNIT), &None, &Some(onward));
    // the feed stops updating while the buyer pays: the paid order must not be stuck
    t.env.ledger().set_timestamp(t.env.ledger().timestamp() + 120);
    let now = t.env.ledger().timestamp();
    assert_eq!(code(t.ramp.try_fair_price(&symbol_short!("JPY"))), Error::NoOraclePrice as u32);
    let ctx = context(i, "9.30", "seller-wise-42", "EUR", "r-stale", now * 1000);
    t.ramp.fulfill(&i, &sign(&t.env, &t.sk, &ctx, now as u32));
    // the cash-out offer exists with no starting quote; it floats, so it prices itself once the feed is back
    let cash = t.ramp.offer(&1);
    assert_eq!((cash.seller, cash.price_e7, cash.available), (family, 0, net(10 * USDC_UNIT)));
}

#[test]
fn remittance_becomes_a_cash_out_offer() {
    let t = setup();
    let o = offer(&t);
    let family = Address::generate(&t.env);
    let onward = Onward { currency: symbol_short!("GBP"), provider: symbol_short!("wise"), payee_hash: payee_hash(&t.env, "gb-acct"), payee_box: Bytes::from_slice(&t.env, b"sealed") };
    // a currency the oracle cannot price is refused up front
    let mut no_price = onward.clone();
    no_price.currency = symbol_short!("IDR");
    let r = t.ramp.try_signal_intent(&t.buyer, &family, &o, &(10 * USDC_UNIT), &None, &Some(no_price));
    assert_eq!(r.unwrap_err().unwrap().get_code(), Error::NoOraclePrice as u32);

    let i = t.ramp.signal_intent(&t.buyer, &family, &o, &(10 * USDC_UNIT), &None, &Some(onward));
    let created = t.env.ledger().timestamp();
    let ctx = context(i, "9.30", "seller-wise-42", "EUR", "r1", created * 1000);
    t.ramp.fulfill(&i, &sign(&t.env, &t.sk, &ctx, created as u32));
    // nothing landed in a wallet: it is an offer in the family's name at the oracle rate
    assert_eq!(t.usdc.balance(&family), 0);
    let cash = t.ramp.offer(&1);
    assert_eq!((cash.seller.clone(), cash.currency, cash.price_e7, cash.available, cash.bond), (family.clone(), symbol_short!("GBP"), 8_000_000, net(10 * USDC_UNIT), 0));
    // it floats at the oracle rate, and the sender can track it from their order
    assert_eq!((cash.premium_bps, t.ramp.onward_offer(&i)), (Some(0), Some(1)));
    assert_eq!(t.ramp.offer(&o).sold, 10 * USDC_UNIT);
    // nobody bought it in two days: anyone may refund it to the sender, no signature needed
    t.env.ledger().set_timestamp(created + 2 * 86_400 + 1);
    let r = t.ramp.try_signal_intent(&t.buyer, &t.buyer, &1, &USDC_UNIT, &None, &None);
    assert_eq!(r.unwrap_err().unwrap().get_code(), Error::Paused as u32);
    t.ramp.close_offer(&1);
    assert!(t.env.auths().is_empty());
    assert_eq!(t.usdc.balance(&family), net(10 * USDC_UNIT));
    assert!(t.ramp.offer(&1).closed);
}

#[test]
fn reference_price_is_time_weighted() {
    let t = setup();
    // (60*1.00 + 600*2.00) / 660 USD per CHF -> 0.5238095 CHF per USDC
    assert_eq!(t.ramp.fair_price(&symbol_short!("CHF")), 5_238_095);
}

#[test]
fn seller_stats_track_release_time() {
    let t = setup();
    let o = offer(&t);
    let i = t.ramp.signal_intent(&t.buyer, &t.buyer, &o, &USDC_UNIT, &None, &None);
    t.env.ledger().set_timestamp(t.env.ledger().timestamp() + 120);
    t.ramp.seller_release(&i);
    let r = t.ramp.reputation(&t.seller);
    assert_eq!((r.fills, r.secs, r.lost), (1, 120, 0));
}

#[test]
fn buyers_who_never_pay_cool_down() {
    let t = setup();
    let o = offer(&t);
    // cancelling your own order in time is free
    let i = t.ramp.signal_intent(&t.buyer, &t.buyer, &o, &USDC_UNIT, &None, &None);
    t.ramp.cancel_intent(&i);
    assert_eq!(t.ramp.buyer_stats(&t.buyer).strikes, 0);
    // letting three expire is not
    for _ in 0..3 {
        let i = t.ramp.signal_intent(&t.buyer, &t.buyer, &o, &USDC_UNIT, &None, &None);
        t.env.ledger().set_timestamp(t.env.ledger().timestamp() + 3_601);
        t.ramp.cancel_intent(&i);
    }
    let r = t.ramp.try_signal_intent(&t.buyer, &t.buyer, &o, &USDC_UNIT, &None, &None);
    assert_eq!(r.unwrap_err().unwrap().get_code(), Error::Cooldown as u32);
    t.env.ledger().set_timestamp(t.env.ledger().timestamp() + 86_400);
    t.ramp.signal_intent(&t.buyer, &t.buyer, &o, &USDC_UNIT, &None, &None);
}

#[test]
fn floating_price_follows_the_oracle() {
    let t = setup();
    let sealed = Bytes::from_slice(&t.env, b"s");
    let terms = |p: i32| Terms { min_order: 0, max_order: 0, gate: None, premium_bps: Some(p) };
    // a premium outside the 3% band is refused
    let r = t.ramp.try_create_offer(&t.seller, &(100 * USDC_UNIT), &symbol_short!("EUR"), &0, &symbol_short!("wise"), &payee_hash(&t.env, "p"), &sealed, &terms(400));
    assert_eq!(r.unwrap_err().unwrap().get_code(), Error::PriceOutOfBand as u32);
    let o = t.ramp.create_offer(&t.seller, &(100 * USDC_UNIT), &symbol_short!("EUR"), &0, &symbol_short!("wise"), &payee_hash(&t.env, "p"), &sealed, &terms(100));
    let fair = t.ramp.fair_price(&symbol_short!("EUR"));
    assert_eq!(t.ramp.offer_price(&o), fair * 10_100 / 10_000);
    let i = t.ramp.signal_intent(&t.buyer, &t.buyer, &o, &(10 * USDC_UNIT), &None, &None);
    assert_eq!(t.ramp.intent(&i).fiat_due, t.ramp.quote(&o, &(10 * USDC_UNIT)));
    t.ramp.set_price(&o, &PRICE);
    assert_eq!((t.ramp.offer_price(&o), t.ramp.offer(&o).premium_bps), (PRICE, None));
}

#[test]
fn paused_offers_take_no_orders() {
    let t = setup();
    let o = offer(&t);
    t.ramp.set_paused(&o, &true);
    let r = t.ramp.try_signal_intent(&t.buyer, &t.buyer, &o, &USDC_UNIT, &None, &None);
    assert_eq!(r.unwrap_err().unwrap().get_code(), Error::Paused as u32);
    t.ramp.set_paused(&o, &false);
    t.ramp.signal_intent(&t.buyer, &t.buyer, &o, &USDC_UNIT, &None, &None);
}

#[test]
fn staked_jurors_are_drawn_for_disputes() {
    let t = setup();
    let sac = StellarAssetClient::new(&t.env, &t.usdc.address);
    let jurors: std::vec::Vec<Address> = (0..4).map(|_| Address::generate(&t.env)).collect();
    for j in &jurors {
        sac.mint(j, &(10 * USDC_UNIT));
    }
    assert_eq!(t.ramp.try_join_panel(&jurors[0], &(5 * USDC_UNIT)).unwrap_err().unwrap().get_code(), Error::StakeTooLow as u32);
    for j in &jurors {
        t.ramp.join_panel(j, &(10 * USDC_UNIT));
    }
    t.ramp.join_panel(&t.seller, &(10 * USDC_UNIT));
    t.ramp.set_policy(&25, &t.admin, &vec![&t.env, t.admin.clone()], &2, &500, &(100 * USDC_UNIT), &(1_000 * USDC_UNIT));
    t.env.ledger().set_timestamp(t.env.ledger().timestamp() + 3_601);
    // someone who joins right before the dispute is not drawn for it
    let late = Address::generate(&t.env);
    sac.mint(&late, &(10 * USDC_UNIT));
    t.ramp.join_panel(&late, &(10 * USDC_UNIT));
    let o = offer(&t);
    let i = t.ramp.signal_intent(&t.buyer, &t.buyer, &o, &(10 * USDC_UNIT), &None, &None);
    t.ramp.dispute(&t.buyer, &i);
    seat(&t.env, &t.ramp, i);
    let panel = t.ramp.panel(&i);
    // three staked jurors, never the seller in the dispute, not the admin while the pool suffices
    assert_eq!(panel.len(), 3);
    assert!(!panel.contains(&t.seller) && !panel.contains(&t.admin) && !panel.contains(&late));
    assert_eq!(t.ramp.try_commit_vote(&t.admin, &i, &BytesN::from_array(&t.env, &[0; 32])).unwrap_err().unwrap().get_code(), Error::NotArbiter as u32);
    // a juror on an open case cannot take the stake and run
    let j0 = panel.get(0).unwrap();
    assert_eq!(t.ramp.try_leave_panel(&j0).unwrap_err().unwrap().get_code(), Error::JurorBusy as u32);
    // one juror votes against the ruling: 10% of their stake goes to the two who carried it
    let dissent = panel.get(2).unwrap();
    vote(&t, &dissent, i, false);
    vote(&t, &j0, i, true);
    vote(&t, &panel.get(1).unwrap(), i, true);
    reveal(&t, i);
    assert_eq!(t.usdc.balance(&t.buyer), net(10 * USDC_UNIT) + USDC_UNIT);
    assert_eq!(t.ramp.juror(&dissent).unwrap().stake, 9 * USDC_UNIT);
    assert_eq!(t.ramp.juror(&panel.get(1).unwrap()).unwrap().stake, 10 * USDC_UNIT + USDC_UNIT / 2);
    let tot = t.ramp.totals();
    assert_eq!((tot.orders, tot.settled, tot.disputes, tot.volume), (1, 1, 1, 10 * USDC_UNIT));
    t.ramp.leave_panel(&j0);
    assert_eq!(t.usdc.balance(&j0), 10 * USDC_UNIT + USDC_UNIT / 2);
    assert!(!t.ramp.pool().contains(&j0));
    // the seller lost: no more panel seats for them once they leave
    t.ramp.leave_panel(&t.seller);
    sac.mint(&t.seller, &(10 * USDC_UNIT));
    assert_eq!(t.ramp.try_join_panel(&t.seller, &(10 * USDC_UNIT)).unwrap_err().unwrap().get_code(), Error::NotArbiter as u32);
    // the pool is capped, so a dispute's footprint (every pool juror) stays within limits
    while t.ramp.pool().len() < 30 {
        let j = Address::generate(&t.env);
        sac.mint(&j, &(10 * USDC_UNIT));
        t.ramp.join_panel(&j, &(10 * USDC_UNIT));
    }
    // a full pool is not closed: a higher stake replaces the lowest idle juror (the slashed
    // dissenter, 9 USDC), who is refunded
    let idle = |a: &Address| t.ramp.juror(a).unwrap().cases == 0;
    let low = t.ramp.pool().iter().filter(|a| idle(a)).min_by_key(|a| t.ramp.juror(a).unwrap().stake).unwrap();
    let floor = t.ramp.juror(&low).unwrap().stake;
    assert!(floor < 10 * USDC_UNIT);
    let extra = Address::generate(&t.env);
    sac.mint(&extra, &(10 * USDC_UNIT));
    let before = t.usdc.balance(&low);
    t.ramp.join_panel(&extra, &(10 * USDC_UNIT));
    assert_eq!(t.ramp.pool().len(), 30);
    assert!(t.ramp.pool().contains(&extra) && !t.ramp.pool().contains(&low));
    assert_eq!(t.usdc.balance(&low), before + floor);
    // the evictor's stake is locked for the warmup, so evicting cannot be repeated for free
    assert_eq!(t.ramp.try_leave_panel(&extra).unwrap_err().unwrap().get_code(), Error::JurorBusy as u32);
    // a seat now costs 10% more than the lowest stake (10 USDC): 10.5 is not enough
    let late2 = Address::generate(&t.env);
    sac.mint(&late2, &(11 * USDC_UNIT));
    assert_eq!(t.ramp.try_join_panel(&late2, &(10 * USDC_UNIT + USDC_UNIT / 2)).unwrap_err().unwrap().get_code(), Error::PoolFull as u32);
    t.ramp.join_panel(&late2, &(11 * USDC_UNIT));
    assert!(t.ramp.pool().contains(&late2));
}

#[test]
fn trusted_sellers_post_half_the_bond() {
    let t = setup();
    let o = offer(&t);
    assert_eq!(t.ramp.offer(&o).bond, 5 * USDC_UNIT);
    for _ in 0..10 {
        let i = t.ramp.signal_intent(&t.buyer, &t.buyer, &o, &USDC_UNIT, &None, &None);
        t.ramp.seller_release(&i);
    }
    let o2 = offer(&t);
    assert_eq!(t.ramp.offer(&o2).bond, 5 * USDC_UNIT / 2);
}

/// Random sequences of every state-changing call. After each step the contract must hold
/// exactly what its offers and jurors account for: available + locked + bond over all offers,
/// plus every juror's stake.
#[test]
fn escrow_always_backs_every_offer() {
    let t = setup();
    StellarAssetClient::new(&t.env, &t.usdc.address).mint(&t.seller, &(100_000 * USDC_UNIT));
    let buyers: std::vec::Vec<Address> = (0..10).map(|_| Address::generate(&t.env)).collect();
    let jurors: std::vec::Vec<Address> = (0..5).map(|_| Address::generate(&t.env)).collect();
    for j in &jurors {
        StellarAssetClient::new(&t.env, &t.usdc.address).mint(j, &(1_000 * USDC_UNIT));
    }
    let sealed = Bytes::from_slice(&t.env, b"s");
    let mut rng = Lcg(2026);
    let mut open: std::vec::Vec<u64> = std::vec::Vec::new();
    let mut pid = 0u32;
    for _ in 0..600 {
        let pick = |rng: &mut Lcg, n: usize| (rng.next() % n.max(1) as u64) as usize;
        let offers = t.ramp.offer_count();
        match rng.next() % 13 {
            0 => {
                let a = (10 + rng.next() % 50) as i128 * USDC_UNIT;
                let _ = t.ramp.try_create_offer(&t.seller, &a, &symbol_short!("EUR"), &PRICE, &symbol_short!("wise"), &payee_hash(&t.env, "seller-wise-42"), &sealed, &open_terms());
            }
            1 | 2 | 10 | 11 | 12 if offers > 0 => {
                let b = &buyers[pick(&mut rng, buyers.len())];
                let a = (1 + rng.next() % 20) as i128 * USDC_UNIT;
                let onward = (rng.next() % 4 == 0).then(|| Onward { currency: symbol_short!("GBP"), provider: symbol_short!("wise"), payee_hash: payee_hash(&t.env, "g"), payee_box: sealed.clone() });
                if let Ok(Ok(i)) = t.ramp.try_signal_intent(b, b, &(rng.next() % offers), &a, &None, &onward) {
                    open.push(i);
                }
            }
            3 if !open.is_empty() => {
                let i = open[pick(&mut rng, open.len())];
                if let Ok(Ok(it)) = t.ramp.try_intent(&i) {
                    let of = t.ramp.offer(&it.offer_id);
                    if of.currency == symbol_short!("EUR") {
                        pid += 1;
                        let due = format!("{}.{:02}", it.fiat_due / 100, it.fiat_due % 100);
                        let ctx = context(i, &due, "seller-wise-42", "EUR", &format!("p{pid}"), it.created * 1000);
                        let _ = t.ramp.try_fulfill(&i, &sign(&t.env, &t.sk, &ctx, it.created as u32));
                    }
                }
            }
            4 if !open.is_empty() => {
                let _ = t.ramp.try_seller_release(&open[pick(&mut rng, open.len())]);
            }
            5 if !open.is_empty() => {
                let i = open[pick(&mut rng, open.len())];
                if let Ok(Ok(it)) = t.ramp.try_intent(&i) {
                    let _ = t.ramp.try_dispute(&it.recipient, &i);
                }
            }
            6 if !open.is_empty() => {
                let to_buyer = rng.next() % 2 == 0;
                let i = open[pick(&mut rng, open.len())];
                let panel = t.ramp.panel(&i);
                if !panel.is_empty() {
                    let m = panel.get(pick(&mut rng, panel.len() as usize) as u32).unwrap();
                    // commit, or reveal if already committed (a wrong guess at the vote is refused)
                    let salt = BytesN::from_array(&t.env, &[if to_buyer { 1 } else { 2 }; 32]);
                    let cm = t.ramp.vote_commitment(&m, &i, &to_buyer, &salt);
                    if t.ramp.try_commit_vote(&m, &i, &cm).is_err() {
                        let _ = t.ramp.try_reveal_vote(&m, &i, &to_buyer, &salt);
                    }
                }
            }
            7 => {
                t.env.ledger().set_timestamp(t.env.ledger().timestamp() + rng.next() % 5_000);
                if !open.is_empty() {
                    let _ = t.ramp.try_cancel_intent(&open[pick(&mut rng, open.len())]);
                }
            }
            8 if offers > 0 => {
                let o = rng.next() % offers;
                let a = (1 + rng.next() % 30) as i128 * USDC_UNIT;
                let _ = t.ramp.try_withdraw(&o, &a);
            }
            9 if offers > 0 => {
                let _ = t.ramp.try_close_offer(&(rng.next() % offers));
                // jurors come and go too
                let j = &jurors[pick(&mut rng, jurors.len())];
                if t.ramp.juror(j).is_some() {
                    let _ = t.ramp.try_leave_panel(j);
                } else {
                    let _ = t.ramp.try_join_panel(j, &(10 * USDC_UNIT));
                }
            }
            _ => {}
        }
        open.retain(|i| t.ramp.try_intent(i).is_ok());
        let mut held = 0i128;
        for o in 0..t.ramp.offer_count() {
            let of = t.ramp.offer(&o);
            assert!(of.available >= 0 && of.locked >= 0 && of.bond >= 0);
            held += of.available + of.locked + of.bond;
        }
        for j in t.ramp.pool().iter() {
            held += t.ramp.juror(&j).unwrap().stake;
        }
        held += t.ramp.insurance();
        assert_eq!(t.usdc.balance(&t.ramp.address), held);
    }
    // the run must have exercised the paths, not just failed calls
    assert!(t.ramp.intent_count() > 50 && t.ramp.offer_count() > 10);
}

fn strkey(a: &Address) -> std::string::String {
    let s = a.to_string();
    let mut b = [0u8; 56];
    s.copy_into_slice(&mut b[..s.len() as usize]);
    std::str::from_utf8(&b[..s.len() as usize]).unwrap().into()
}

#[test]
fn proves_payments_for_trustless_work_escrows() {
    let t = setup();
    let escrow = Address::generate(&t.env);
    let id = format!("{}:{}", strkey(&escrow), strkey(&t.seller));
    t.ramp.register_escrow(&t.seller, &escrow, &symbol_short!("wise"), &payee_hash(&t.env, "seller-wise-42"), &symbol_short!("EUR"), &50_000);
    let e = t.ramp.try_register_escrow(&t.seller, &escrow, &symbol_short!("wise"), &payee_hash(&t.env, "x"), &symbol_short!("EUR"), &1).unwrap_err().unwrap().get_code();
    assert_eq!(e, Error::EscrowExists as u32);
    // terms someone else registers for the same escrow sit under their own name, apart
    let stranger = Address::generate(&t.env);
    t.ramp.register_escrow(&stranger, &escrow, &symbol_short!("wise"), &payee_hash(&t.env, "x"), &symbol_short!("EUR"), &1);
    let now = t.env.ledger().timestamp();
    let ctx = |msg: &str, amount: &str, pid: &str| context(0, amount, "seller-wise-42", "EUR", pid, now * 1000).replace(r#""contextMessage":"0""#, &format!(r#""contextMessage":"{msg}""#));
    let err = |c: &str| t.ramp.try_prove_escrow(&t.seller, &escrow, &sign(&t.env, &t.sk, c, now as u32)).unwrap_err().unwrap().get_code();
    assert_eq!(err(&ctx(&id, "499.99", "9")), Error::AmountTooLow as u32);
    // the bare escrow id, without the seller, does not match
    assert_eq!(err(&ctx(&strkey(&escrow), "500.00", "9")), Error::WrongIntent as u32);
    // a proof made for a Titian order, or another escrow, cannot release this one
    assert_eq!(err(&ctx("0", "500.00", "9")), Error::WrongIntent as u32);
    assert_eq!(err(&ctx(&strkey(&Address::generate(&t.env)), "500.00", "9")), Error::WrongIntent as u32);
    t.ramp.prove_escrow(&t.seller, &escrow, &sign(&t.env, &t.sk, &ctx(&id, "500.00", "9"), now as u32));
    assert_eq!(t.ramp.escrow(&t.seller, &escrow).unwrap().paid, Some(Bytes::from_slice(&t.env, b"9")));
    assert_eq!(err(&ctx(&id, "500.00", "10")), Error::EscrowPaid as u32);
    assert_eq!(t.ramp.escrow(&stranger, &escrow).unwrap().paid, None);
    // the stranger's look-alike terms cannot take the buyer's proof for the real seller
    let twin = Address::generate(&t.env);
    t.ramp.register_escrow(&twin, &escrow, &symbol_short!("wise"), &payee_hash(&t.env, "seller-wise-42"), &symbol_short!("EUR"), &50_000);
    let c = ctx(&id, "500.00", "11");
    assert_eq!(t.ramp.try_prove_escrow(&twin, &escrow, &sign(&t.env, &t.sk, &c, now as u32)).unwrap_err().unwrap().get_code(), Error::WrongIntent as u32);
    // the transfer is spent for Titian orders too
    let o = offer(&t);
    let i = t.ramp.signal_intent(&t.buyer, &t.buyer, &o, &(10 * USDC_UNIT), &None, &None);
    assert_eq!(fulfill_err(&t, i, &context(i, "9.30", "seller-wise-42", "EUR", "9", now * 1000)), Error::PaymentAlreadyUsed as u32);
}

/// From reclaim-js-sdk's test suite.
#[test]
fn verifies_real_reclaim_attestor_signature() {
    check_real_proof(include_str!("real_reclaim_proof.json"), "mushaheedsyed", "mushaheedsyeD");
}

/// Made by us on 2026-12-20 against the public attestor (a CoinGecko price, contextMessage "7"),
/// so the proof and its intent binding come from the live network, not a test key.
#[test]
fn verifies_a_fresh_proof_from_the_live_attestor() {
    check_real_proof(include_str!("real_attestor_2026.json"), "\"contextMessage\":\"7\"", "\"contextMessage\":\"8\"");
}

#[test]
fn verifies_a_real_paypal_sandbox_payment_proof() {
    // a 1.00 USD PayPal sandbox payment, proven through Reclaim's public attestor by
    // web/scripts/paypal.ts with the order id in the context (here a dummy, 999999)
    let json = include_str!("real_paypal_2026.json");
    check_real_proof(json, "\"amount\":\"1\"", "\"amount\":\"9\"");
    let j: serde_json::Value = serde_json::from_str(json).unwrap();
    let ctx = j["context"].as_str().unwrap().as_bytes();
    assert_eq!(crate::proof::json_str(ctx, b"contextMessage"), Some(&b"999999"[..]));
    assert_eq!(crate::proof::json_param(ctx, b"payee"), Some(&b"sb-3r5va54676617@business.example.com"[..]));
    assert_eq!(crate::proof::json_param(ctx, b"paymentId"), Some(&b"38P50749DH370642R"[..]));
    let at = crate::proof::json_param(ctx, b"paidAt").unwrap();
    assert_eq!(crate::proof::parse_iso8601(at), Some(1_797_747_914));
}



// ---- Trustless Work escrow stand-in: the fields and calls Titian uses ----
#[contract]
struct MockEscrow;
#[contractimpl]
impl MockEscrow {
    pub fn __constructor(env: Env, e: crate::tw::TwEscrow) {
        env.storage().instance().set(&0u32, &e);
    }
    pub fn get_escrow(env: Env) -> crate::tw::TwEscrow {
        env.storage().instance().get(&0u32).unwrap()
    }
    pub fn resolve_dispute(env: Env, dispute_resolver: Address, trustless_work_address: Address, distributions: Map<Address, i128>) {
        dispute_resolver.require_auth();
        let _ = trustless_work_address;
        let mut e = Self::get_escrow(env.clone());
        assert!(e.flags.disputed && !e.flags.resolved && e.roles.dispute_resolver == dispute_resolver);
        e.flags.resolved = true;
        env.storage().instance().set(&0u32, &e);
        let usdc = token::Client::new(&env, &e.trustline.address);
        for (to, amount) in distributions.iter() {
            usdc.transfer(&env.current_contract_address(), &to, &amount);
        }
    }
}

fn tw_escrow(t: &T, engagement: &str, receiver: &Address, disputed: bool) -> Address {
    let s = |v: &str| soroban_sdk::String::from_str(&t.env, v);
    let other = Address::generate(&t.env);
    let roles = crate::tw::TwRoles { approver: other.clone(), dispute_resolver: t.ramp.address.clone(), platform: other.clone(), receiver: receiver.clone(), release_signer: other.clone(), service_provider: other };
    let e = crate::tw::TwEscrow {
        amount: 50 * USDC_UNIT,
        description: s("Pay 500.00 EUR to seller-wise-42 by bank transfer, then prove it on Titian"),
        engagement_id: s(engagement),
        flags: crate::tw::TwFlags { disputed, released: false, resolved: false },
        milestones: Vec::new(&t.env),
        platform_fee: 25,
        receiver_memo: 0,
        roles,
        title: s("Titian"),
        trustline: crate::tw::TwTrustline { address: t.usdc.address.clone() },
    };
    let a = t.env.register(MockEscrow, (e,));
    StellarAssetClient::new(&t.env, &t.usdc.address).mint(&a, &(50 * USDC_UNIT));
    a
}

#[test]
fn the_contract_resolves_escrow_disputes_by_rule() {
    let t = setup();
    t.ramp.set_tw_platform(&Address::generate(&t.env));
    let buyer = Address::generate(&t.env);
    let eid = format!("titian:{}", strkey(&t.seller));
    let code = |r: Result<Result<(), _>, Result<soroban_sdk::Error, _>>| r.unwrap_err().unwrap().get_code();
    let reg = |seller: &Address, e: &Address| t.ramp.register_escrow(seller, e, &symbol_short!("wise"), &payee_hash(&t.env, "seller-wise-42"), &symbol_short!("EUR"), &50_000);

    // unpaid: nothing moves before the refund time, then everything goes back to the seller
    let unpaid = tw_escrow(&t, &eid, &buyer, true);
    reg(&t.seller, &unpaid);
    assert_eq!(code(t.ramp.try_resolve_escrow(&t.seller, &unpaid)), Error::IntentNotExpired as u32);

    // paid: the buyer's proof sends it to the buyer at once
    let paid = tw_escrow(&t, &eid, &buyer, true);
    reg(&t.seller, &paid);
    let now = t.env.ledger().timestamp();
    let msg = format!("{}:{}", strkey(&paid), strkey(&t.seller));
    let c = context(0, "500.00", "seller-wise-42", "EUR", "21", now * 1000).replace(r#""contextMessage":"0""#, &format!(r#""contextMessage":"{msg}""#));
    t.ramp.prove_escrow(&t.seller, &paid, &sign(&t.env, &t.sk, &c, now as u32));
    t.ramp.resolve_escrow(&t.seller, &paid);
    assert_eq!(t.usdc.balance(&buyer), 50 * USDC_UNIT);
    // once resolved it cannot be resolved again
    assert_eq!(code(t.ramp.try_resolve_escrow(&t.seller, &paid)), Error::NotDisputed as u32);

    // a stranger's look-alike terms on the seller's escrow cannot collect the refund
    let stranger = Address::generate(&t.env);
    reg(&stranger, &unpaid);
    // an escrow that is not disputed is left alone
    let calm = tw_escrow(&t, &eid, &buyer, false);
    reg(&t.seller, &calm);
    t.env.ledger().set_timestamp(now + 86_400);
    assert_eq!(code(t.ramp.try_resolve_escrow(&stranger, &unpaid)), Error::NotParty as u32);
    assert_eq!(code(t.ramp.try_resolve_escrow(&t.seller, &calm)), Error::NotDisputed as u32);
    let before = t.usdc.balance(&t.seller);
    t.ramp.resolve_escrow(&t.seller, &unpaid);
    assert_eq!(t.usdc.balance(&t.seller), before + 50 * USDC_UNIT);
}

#[test]
fn optimistic_claims_settle_unless_the_seller_objects() {
    let t = setup();
    let o = offer(&t);
    let i = t.ramp.signal_intent(&t.buyer, &t.buyer, &o, &(10 * USDC_UNIT), &None, &None);
    let code = |r: Result<Result<(), _>, Result<soroban_sdk::Error, _>>| r.unwrap_err().unwrap().get_code();
    // only on offers that opted in, with a window long enough to answer
    assert_eq!(code(t.ramp.try_claim_paid(&t.buyer, &i)), Error::NotOptimistic as u32);
    assert_eq!(code(t.ramp.try_set_optimistic(&o, &60)), Error::BadAmount as u32);
    t.ramp.set_optimistic(&o, &7_200);
    let stranger = Address::generate(&t.env);
    assert_eq!(code(t.ramp.try_claim_paid(&stranger, &i)), Error::NotParty as u32);
    t.ramp.claim_paid(&t.buyer, &i);
    assert_eq!(code(t.ramp.try_claim_paid(&t.buyer, &i)), Error::Claimed as u32);
    // after expiry nobody can cancel a claimed order away from the buyer
    let start = t.env.ledger().timestamp();
    t.env.ledger().set_timestamp(start + 3_601);
    assert_eq!(code(t.ramp.try_cancel_intent(&i)), Error::Claimed as u32);
    assert_eq!(code(t.ramp.try_finalize(&i)), Error::IntentNotExpired as u32);
    t.env.ledger().set_timestamp(start + 7_200);
    t.ramp.finalize(&i);
    assert_eq!(t.usdc.balance(&t.buyer), net(10 * USDC_UNIT));

    // a claim made a minute before expiry: the seller still has the whole window to object
    let late = t.ramp.signal_intent(&t.buyer, &t.buyer, &o, &(10 * USDC_UNIT), &None, &None);
    let made = t.env.ledger().timestamp();
    t.env.ledger().set_timestamp(made + 3_540);
    t.ramp.claim_paid(&t.buyer, &late);
    t.env.ledger().set_timestamp(made + 7_000);
    t.ramp.dispute(&t.seller, &late);
    seat(&t.env, &t.ramp, late);
    assert_eq!(code(t.ramp.try_finalize(&late)), Error::Disputed as u32);
    vote(&t, &t.admin, late, false);
    reveal(&t, late);

    // the seller objects in time: the panel decides, finalize cannot
    let i2 = t.ramp.signal_intent(&t.buyer, &t.buyer, &o, &(10 * USDC_UNIT), &None, &None);
    t.ramp.claim_paid(&t.buyer, &i2);
    t.ramp.dispute(&t.seller, &i2);
    seat(&t.env, &t.ramp, i2);
    t.env.ledger().set_timestamp(start + 20_000);
    assert_eq!(code(t.ramp.try_finalize(&i2)), Error::Disputed as u32);
}

#[test]
fn insurance_tops_up_a_missing_bond_by_rule() {
    let t = setup();
    let (a1, a2, a3) = (Address::generate(&t.env), Address::generate(&t.env), Address::generate(&t.env));
    // no seller bond at all: the 10% owed to a wronged buyer has to come from somewhere
    t.ramp.set_policy(&25, &t.admin, &vec![&t.env, a1.clone(), a2.clone(), a3.clone()], &2, &0, &(100 * USDC_UNIT), &(1_000 * USDC_UNIT));
    let o = offer(&t);
    assert_eq!(t.ramp.offer(&o).bond, 0);
    let i = t.ramp.signal_intent(&t.buyer, &t.buyer, &o, &(10 * USDC_UNIT), &None, &None);
    t.ramp.seller_release(&i);
    let pool = t.ramp.insurance();
    assert!(pool > 0);
    let before = t.usdc.balance(&t.buyer);
    let i = t.ramp.signal_intent(&t.buyer, &t.buyer, &o, &(10 * USDC_UNIT), &None, &None);
    t.ramp.dispute(&t.buyer, &i);
    seat(&t.env, &t.ramp, i);
    vote(&t, &a1, i, true);
    vote(&t, &a2, i, true);
    reveal(&t, i);
    // the pool pays by rule, up to the 10% owed and up to what this seller's sales paid in;
    // nobody decides it, and no admin can
    assert_eq!(t.usdc.balance(&t.buyer) - before, net(10 * USDC_UNIT) + pool);
    // what is left is this order's own share of the fee
    assert_eq!(t.ramp.insurance(), (10 * USDC_UNIT - net(10 * USDC_UNIT)) / 5);
}

fn code<T, E>(r: Result<T, Result<soroban_sdk::Error, E>>) -> u32 {
    match r { Err(Ok(e)) => e.get_code(), _ => panic!("expected a contract error") }
}

/// 100 USDC order with a three-arbiter first panel and three fresh arbiters for an appeal.
fn large_dispute(t: &T) -> (u64, u64, [Address; 6]) {
    let a: [Address; 6] = core::array::from_fn(|_| Address::generate(&t.env));
    t.ramp.set_policy(&25, &t.admin, &Vec::from_slice(&t.env, &a), &2, &500, &(100 * USDC_UNIT), &(1_000 * USDC_UNIT));
    let o = offer(&t);
    let i = t.ramp.signal_intent(&t.buyer, &t.buyer, &o, &(100 * USDC_UNIT), &None, &None);
    t.ramp.dispute(&t.buyer, &i);
    seat(&t.env, &t.ramp, i);
    (o, i, a)
}

#[test]
fn large_orders_can_appeal_to_a_fresh_panel() {
    let t = setup();
    let (o, i, a) = large_dispute(&t);
    assert_eq!(t.ramp.panel(&i), Vec::from_slice(&t.env, &a[..3]));
    vote(&t, &a[0], i, false);
    vote(&t, &a[1], i, false);
    reveal(&t, i);
    // a ruling on a large order waits: nothing moved, no more votes, no timeout refund
    assert_eq!(t.ramp.offer(&o).locked, 100 * USDC_UNIT);
    assert!(!t.ramp.ruling(&i).unwrap().to_buyer);
    assert_eq!(code(t.ramp.try_commit_vote(&a[2], &i, &BytesN::from_array(&t.env, &[0; 32]))), Error::Ruled as u32);
    assert_eq!(code(t.ramp.try_execute_ruling(&i)), Error::Ruled as u32);
    // only the losing side appeals, once, posting 5%
    assert_eq!(code(t.ramp.try_appeal(&t.seller, &i)), Error::NotParty as u32);
    StellarAssetClient::new(&t.env, &t.usdc.address).mint(&t.buyer, &(5 * USDC_UNIT));
    t.ramp.appeal(&t.buyer, &i);
    seat(&t.env, &t.ramp, i);
    assert_eq!(t.usdc.balance(&t.buyer), 0);
    assert_eq!(code(t.ramp.try_appeal(&t.buyer, &i)), Error::AppealClosed as u32);
    // a new panel, as large, with nobody from the first one; the seller cannot dodge the
    // ruling by releasing by hand
    assert_eq!(t.ramp.panel(&i), Vec::from_slice(&t.env, &a[3..]));
    assert_eq!(code(t.ramp.try_seller_release(&i)), Error::Ruled as u32);
    assert_eq!(code(t.ramp.try_commit_vote(&a[0], &i, &BytesN::from_array(&t.env, &[0; 32]))), Error::NotArbiter as u32);
    vote(&t, &a[3], i, true);
    vote(&t, &a[4], i, true);
    reveal(&t, i);
    // overturned and final: the buyer gets the USDC, 10% from the bond, and the appeal bond back
    assert_eq!(t.usdc.balance(&t.buyer), net(100 * USDC_UNIT) + 5 * USDC_UNIT + 5 * USDC_UNIT);
    assert_eq!(t.ramp.offer(&o).bond, 0);
    assert!(t.ramp.ruling(&i).is_none());
}

#[test]
fn colluding_pairs_cannot_drain_the_insurance_pool() {
    let t = setup();
    let (a1, a2, a3) = (Address::generate(&t.env), Address::generate(&t.env), Address::generate(&t.env));
    t.ramp.set_policy(&25, &t.admin, &vec![&t.env, a1.clone(), a2.clone(), a3.clone()], &2, &0, &(100 * USDC_UNIT), &(1_000 * USDC_UNIT));
    // an honest seller's sales fill the pool
    let o = offer(&t);
    let i = t.ramp.signal_intent(&t.buyer, &t.buyer, &o, &(10 * USDC_UNIT), &None, &None);
    t.ramp.seller_release(&i);
    let pool = t.ramp.insurance();
    // a fresh seller with no sales loses a dispute to their own sock puppet: nothing from the pool
    let sock = Address::generate(&t.env);
    StellarAssetClient::new(&t.env, &t.usdc.address).mint(&sock, &(100 * USDC_UNIT));
    let sealed = Bytes::from_slice(&t.env, b"x");
    let o2 = t.ramp.create_offer(&sock, &(100 * USDC_UNIT), &symbol_short!("EUR"), &PRICE, &symbol_short!("wise"), &payee_hash(&t.env, "sock"), &sealed, &open_terms());
    let puppet = Address::generate(&t.env);
    let i2 = t.ramp.signal_intent(&puppet, &puppet, &o2, &(10 * USDC_UNIT), &None, &None);
    t.ramp.dispute(&puppet, &i2);
    seat(&t.env, &t.ramp, i2);
    vote(&t, &a1, i2, true);
    vote(&t, &a2, i2, true);
    reveal(&t, i2);
    assert_eq!(t.usdc.balance(&puppet), net(10 * USDC_UNIT));
    // the honest seller's insurance is untouched (plus this order's own fee share)
    assert_eq!(t.ramp.insurance(), pool + (10 * USDC_UNIT - net(10 * USDC_UNIT)) / 5);
}

#[test]
fn an_unappealed_ruling_executes_after_the_window() {
    let t = setup();
    let (o, i, a) = large_dispute(&t);
    vote(&t, &a[0], i, true);
    vote(&t, &a[2], i, true);
    reveal(&t, i);
    let now = t.env.ledger().timestamp();
    t.env.ledger().set_timestamp(now + 86_401);
    assert_eq!(code(t.ramp.try_appeal(&t.seller, &i)), Error::AppealClosed as u32);
    // even long past the dispute window, a ruled order is not refunded by timeout
    t.env.ledger().set_timestamp(now + 8 * 86_400);
    assert_eq!(code(t.ramp.try_cancel_intent(&i)), Error::Ruled as u32);
    t.ramp.execute_ruling(&i);
    assert_eq!(t.usdc.balance(&t.buyer), net(100 * USDC_UNIT) + 5 * USDC_UNIT);
    assert_eq!(t.ramp.offer(&o).locked, 0);
}

#[test]
fn an_overturned_first_panel_is_the_one_slashed() {
    let t = setup();
    let sac = StellarAssetClient::new(&t.env, &t.usdc.address);
    let jurors: std::vec::Vec<Address> = (0..6).map(|_| Address::generate(&t.env)).collect();
    for j in &jurors {
        sac.mint(j, &(10 * USDC_UNIT));
        t.ramp.join_panel(j, &(10 * USDC_UNIT));
    }
    t.env.ledger().set_timestamp(t.env.ledger().timestamp() + 3_601);
    let (_, i, _) = large_dispute(&t);
    let first = t.ramp.panel(&i);
    // two jurors of the first panel rule the buyer out
    vote(&t, &first.get(0).unwrap(), i, false);
    vote(&t, &first.get(1).unwrap(), i, false);
    reveal(&t, i);
    sac.mint(&t.buyer, &(5 * USDC_UNIT));
    t.ramp.appeal(&t.buyer, &i);
    seat(&t.env, &t.ramp, i);
    let second = t.ramp.panel(&i);
    assert_eq!(second.len(), 3);
    assert!(second.iter().all(|j| !first.contains(&j)));
    // the first panel's jurors cannot take their stake and run before the appeal ends
    assert_eq!(code(t.ramp.try_leave_panel(&first.get(0).unwrap())), Error::JurorBusy as u32);
    vote(&t, &second.get(0).unwrap(), i, true);
    vote(&t, &second.get(1).unwrap(), i, true);
    reveal(&t, i);
    // judged against the final outcome: the two who ruled wrongly lose 10%, paid to the two
    // who got it right
    for k in 0..2 {
        assert_eq!(t.ramp.juror(&first.get(k).unwrap()).unwrap().stake, 9 * USDC_UNIT);
        assert_eq!(t.ramp.juror(&second.get(k).unwrap()).unwrap().stake, 11 * USDC_UNIT);
    }
    t.ramp.leave_panel(&first.get(0).unwrap());
}

#[test]
fn votes_stay_sealed_until_the_panel_has_committed() {
    let t = setup();
    let (a1, a2, a3) = (Address::generate(&t.env), Address::generate(&t.env), Address::generate(&t.env));
    t.ramp.set_policy(&25, &t.admin, &vec![&t.env, a1.clone(), a2.clone(), a3.clone()], &2, &500, &(100 * USDC_UNIT), &(1_000 * USDC_UNIT));
    let o = offer(&t);
    let i = t.ramp.signal_intent(&t.buyer, &t.buyer, &o, &(10 * USDC_UNIT), &None, &None);
    t.ramp.dispute(&t.buyer, &i);
    seat(&t.env, &t.ramp, i);
    let salt = |n: u8| BytesN::from_array(&t.env, &[n; 32]);
    let c1 = t.ramp.vote_commitment(&a1, &i, &true, &salt(1));
    t.ramp.commit_vote(&a1, &i, &c1);
    // nobody reveals while a juror can still commit after seeing it
    assert_eq!(code(t.ramp.try_reveal_vote(&a1, &i, &true, &salt(1))), Error::RevealNotOpen as u32);
    // copying a1's commitment does not let a2 reveal a1's vote: the commitment names its juror
    t.ramp.commit_vote(&a2, &i, &c1);
    let c3 = t.ramp.vote_commitment(&a3, &i, &false, &salt(3));
    t.ramp.commit_vote(&a3, &i, &c3);
    assert_eq!(code(t.ramp.try_reveal_vote(&a2, &i, &true, &salt(1))), Error::BadReveal as u32);
    // a wrong salt or a different vote than the one committed is refused
    assert_eq!(code(t.ramp.try_reveal_vote(&a3, &i, &true, &salt(3))), Error::BadReveal as u32);
    assert_eq!(code(t.ramp.try_reveal_vote(&a1, &i, &true, &salt(9))), Error::BadReveal as u32);
    t.ramp.reveal_vote(&a1, &i, &true, &salt(1));
    assert_eq!(code(t.ramp.try_reveal_vote(&a1, &i, &true, &salt(1))), Error::AlreadyVoted as u32);
    t.ramp.reveal_vote(&a3, &i, &false, &salt(3));
    assert_eq!(t.usdc.balance(&t.buyer), 0, "split 1-1: no ruling yet");
}

#[test]
fn a_juror_who_never_commits_cannot_hold_the_panel_up() {
    let t = setup();
    let (a1, a2, a3) = (Address::generate(&t.env), Address::generate(&t.env), Address::generate(&t.env));
    t.ramp.set_policy(&25, &t.admin, &vec![&t.env, a1.clone(), a2.clone(), a3.clone()], &2, &500, &(100 * USDC_UNIT), &(1_000 * USDC_UNIT));
    let o = offer(&t);
    let i = t.ramp.signal_intent(&t.buyer, &t.buyer, &o, &(10 * USDC_UNIT), &None, &None);
    t.ramp.dispute(&t.buyer, &i);
    seat(&t.env, &t.ramp, i);
    let salt = BytesN::from_array(&t.env, &[5; 32]);
    for a in [&a1, &a2] {
        let c = t.ramp.vote_commitment(a, &i, &true, &salt);
        t.ramp.commit_vote(a, &i, &c);
    }
    assert_eq!(code(t.ramp.try_reveal_vote(&a1, &i, &true, &salt)), Error::RevealNotOpen as u32);
    t.env.ledger().set_timestamp(t.env.ledger().timestamp() + COMMIT_WINDOW);
    // the window has passed: reveals open, and a late commitment is refused
    let fee = t.ramp.intent(&i).fee;
    let late = t.ramp.vote_commitment(&a3, &i, &false, &salt);
    assert_eq!(code(t.ramp.try_commit_vote(&a3, &i, &late)), Error::RevealOpen as u32);
    t.ramp.reveal_vote(&a1, &i, &true, &salt);
    t.ramp.reveal_vote(&a2, &i, &true, &salt);
    // the order, less the fee, plus 10% of it from the seller's bond
    assert_eq!(t.usdc.balance(&t.buyer), 10 * USDC_UNIT - fee + USDC_UNIT);
}

#[test]
fn a_buyer_deposit_is_returned_on_payment_and_forfeited_on_expiry() {
    let t = setup();
    let o = offer(&t);
    StellarAssetClient::new(&t.env, &t.usdc.address).mint(&t.buyer, &(2 * USDC_UNIT));
    assert_eq!(code(t.ramp.try_set_buyer_deposit(&o, &1_001)), Error::BadAmount as u32);
    t.ramp.set_buyer_deposit(&o, &500); // 5% of each order
    let seller_before = t.usdc.balance(&t.seller);

    // paid and proven: the deposit comes back with the USDC
    let i = t.ramp.signal_intent(&t.buyer, &t.buyer, &o, &(10 * USDC_UNIT), &None, &None);
    assert_eq!(t.ramp.deposit(&i), Some(Deposit { by: t.buyer.clone(), amount: USDC_UNIT / 2 }));
    assert_eq!(t.usdc.balance(&t.buyer), 2 * USDC_UNIT - USDC_UNIT / 2);
    let now = t.env.ledger().timestamp();
    let ctx = context(i, "9.30", "seller-wise-42", "EUR", "777", now * 1000);
    t.ramp.fulfill(&i, &sign(&t.env, &t.sk, &ctx, now as u32));
    assert_eq!(t.usdc.balance(&t.buyer), 2 * USDC_UNIT + net(10 * USDC_UNIT));
    assert_eq!(t.ramp.deposit(&i), None);

    // reserved and left to expire: the seller keeps the deposit for the hour it was locked
    let j = t.ramp.signal_intent(&t.buyer, &t.buyer, &o, &(10 * USDC_UNIT), &None, &None);
    t.env.ledger().set_timestamp(t.ramp.intent(&j).expires + 1);
    t.ramp.cancel_intent(&j);
    assert_eq!(t.usdc.balance(&t.seller), seller_before + USDC_UNIT / 2);
    assert_eq!(t.usdc.balance(&t.buyer), 2 * USDC_UNIT - USDC_UNIT / 2 + net(10 * USDC_UNIT));

    // a buyer with nothing to deposit cannot lock the offer at all
    let stranger = Address::generate(&t.env);
    assert!(t.ramp.try_signal_intent(&stranger, &stranger, &o, &(10 * USDC_UNIT), &None, &None).is_err());
}

#[test]
fn the_two_sides_can_settle_a_dispute_without_the_panel() {
    let t = setup();
    let o = offer(&t);
    let i = t.ramp.signal_intent(&t.buyer, &t.buyer, &o, &(10 * USDC_UNIT), &None, &None);
    // only a disputed order is mediated, and only by its two owners
    assert_eq!(code(t.ramp.try_propose_split(&t.seller, &i, &4_000)), Error::NotDisputed as u32);
    t.ramp.dispute(&t.buyer, &i);
    seat(&t.env, &t.ramp, i);
    let stranger = Address::generate(&t.env);
    assert_eq!(code(t.ramp.try_propose_split(&stranger, &i, &4_000)), Error::NotParty as u32);
    assert_eq!(code(t.ramp.try_propose_split(&t.seller, &i, &10_001)), Error::BadAmount as u32);
    assert_eq!(code(t.ramp.try_accept_split(&t.buyer, &i)), Error::NoSplit as u32);
    t.ramp.propose_split(&t.seller, &i, &4_000);
    // the proposer cannot accept its own split
    assert_eq!(code(t.ramp.try_accept_split(&t.seller, &i)), Error::NoSplit as u32);
    let bond = t.ramp.offer(&o).bond;
    t.ramp.accept_split(&t.buyer, &i);
    // 40% to the buyer, 60% back to the offer; no fee, no slash, no lost dispute on record
    assert_eq!(t.usdc.balance(&t.buyer), 4 * USDC_UNIT);
    let of = t.ramp.offer(&o);
    assert_eq!((of.available, of.locked, of.bond), (96 * USDC_UNIT, 0, bond));
    assert_eq!(t.ramp.reputation(&t.seller).lost, 0);
    assert!(t.ramp.try_intent(&i).is_err(), "the order is closed");
}

#[test]
fn risky_rails_get_a_smaller_share_of_the_buyer_limit() {
    let t = setup();
    let o = offer(&t);
    // a new buyer may reserve its whole 100 USDC limit on a safe rail; offer holds 100
    assert_eq!(code(t.ramp.try_set_rail_risk(&symbol_short!("wise"), &50)), Error::BadAmount as u32);
    t.ramp.set_rail_risk(&symbol_short!("wise"), &2_500); // a quarter of the limit on this rail
    assert_eq!(code(t.ramp.try_signal_intent(&t.buyer, &t.buyer, &o, &(26 * USDC_UNIT), &None, &None)), Error::OverLimit as u32);
    t.ramp.signal_intent(&t.buyer, &t.buyer, &o, &(25 * USDC_UNIT), &None, &None);
}

// ---- post-settlement hooks ----

/// A savings vault a buyer can send their USDC into on settlement.
#[contract]
pub struct Vault;

#[contractimpl]
impl Vault {
    pub fn __constructor(env: Env, ramp: Address, usdc: Address) {
        env.storage().instance().set(&symbol_short!("ramp"), &ramp);
        env.storage().instance().set(&symbol_short!("usdc"), &usdc);
    }
    pub fn on_settle(env: Env, _intent_id: u64, recipient: Address, amount: i128) {
        let ramp: Address = env.storage().instance().get(&symbol_short!("ramp")).unwrap();
        let usdc: Address = env.storage().instance().get(&symbol_short!("usdc")).unwrap();
        let me = env.current_contract_address();
        token::Client::new(&env, &usdc).transfer_from(&me, &ramp, &me, &amount);
        let b: i128 = env.storage().instance().get(&recipient).unwrap_or(0);
        env.storage().instance().set(&recipient, &(b + amount));
    }
    pub fn saved(env: Env, who: Address) -> i128 {
        env.storage().instance().get(&who).unwrap_or(0)
    }
}

#[contract]
pub struct BrokenHook;

#[contractimpl]
impl BrokenHook {
    pub fn on_settle(_env: Env, _intent_id: u64, _recipient: Address, _amount: i128) {
        panic!("this hook is broken");
    }
}

#[test]
fn a_buyer_can_route_the_usdc_into_a_contract_and_a_broken_hook_still_pays_them() {
    let t = setup();
    let o = offer(&t);
    let vault = t.env.register(Vault, (t.ramp.address.clone(), t.usdc.address.clone()));
    let i = t.ramp.signal_intent(&t.buyer, &t.buyer, &o, &(10 * USDC_UNIT), &None, &None);
    t.ramp.set_hook(&i, &vault);
    let now = t.env.ledger().timestamp();
    t.ramp.fulfill(&i, &sign(&t.env, &t.sk, &context(i, "9.30", "seller-wise-42", "EUR", "777", now * 1000), now as u32));
    assert_eq!(t.usdc.balance(&t.buyer), 0, "the USDC went into the vault");
    assert_eq!(VaultClient::new(&t.env, &vault).saved(&t.buyer), net(10 * USDC_UNIT));
    assert_eq!(t.usdc.allowance(&t.ramp.address, &vault), 0, "no allowance is left behind");

    let broken = t.env.register(BrokenHook, ());
    let j = t.ramp.signal_intent(&t.buyer, &t.buyer, &o, &(10 * USDC_UNIT), &None, &None);
    t.ramp.set_hook(&j, &broken);
    let ctx = context(j, "9.30", "seller-wise-42", "EUR", "778", now * 1000);
    t.ramp.fulfill(&j, &sign(&t.env, &t.sk, &ctx, now as u32));
    assert_eq!(t.usdc.balance(&t.buyer), net(10 * USDC_UNIT), "a failing hook falls back to paying the buyer");
}

// ---- v1.5: multi-source price guard ----

fn feed(env: &Env, id: &str) -> soroban_sdk::String {
    soroban_sdk::String::from_str(env, id)
}

/// A RedStone-shaped and a Reflector-CEX-shaped source, fresh and on their references:
/// USDC 1.00 on both, EURC 1.08 (what the primary feed averages for EUR).
fn extra_sources(t: &T) -> (MockRedStoneClient<'static>, MockReflectorClient<'static>) {
    let rs = MockRedStoneClient::new(&t.env, &t.env.register(MockRedStone, ()));
    let cex = MockReflectorClient::new(&t.env, &t.env.register(MockReflector, ()));
    let now = t.env.ledger().timestamp();
    rs.set(&feed(&t.env, "USDC"), &100_000_000, &now);
    cex.set(&symbol_short!("USDC"), &100_000_000_000_000, &now);
    cex.set(&symbol_short!("EURC"), &108_000_000_000_000, &now);
    (rs, cex)
}

fn peg_guard(t: &T, rs: &Address, cex: &Address, quorum: u32) -> Guard {
    let sources = vec![&t.env, Source::RedStone(rs.clone(), feed(&t.env, "USDC")), Source::Reflector(cex.clone(), symbol_short!("USDC"))];
    Guard { sources, quorum, max_age: 86_400, max_div_bps: 100 }
}

fn reserve(t: &T, o: u64) -> u32 {
    match t.ramp.try_signal_intent(&t.buyer, &t.buyer, &o, &USDC_UNIT, &None, &None) {
        Ok(Ok(i)) => {
            t.ramp.cancel_intent(&i);
            0
        }
        r => code(r),
    }
}

#[test]
fn usdc_peg_guard_refuses_a_depeg_a_stale_source_and_a_missing_quorum() {
    let t = setup();
    let o = offer(&t);
    let usdc = symbol_short!("USDC");
    // no guard: v1.4 behaviour, one source behind each currency
    assert_eq!((t.ramp.price_sources(&symbol_short!("EUR")), t.ramp.price_sources(&usdc), t.ramp.price_sources(&symbol_short!("USD"))), (1, 0, 1));
    let (rs, cex) = extra_sources(&t);
    t.ramp.set_guard(&usdc, &Some(peg_guard(&t, &rs.address, &cex.address, 2)));
    // fresh and agreeing: orders go through, two sources back the peg
    assert_eq!((reserve(&t, o), t.ramp.price_sources(&usdc)), (0, 2));
    assert_eq!(t.ramp.fair_price(&symbol_short!("EUR")), 9_259_259);

    // Reflector CEX says USDC is at 0.985: 150 bps off, beyond the 100 bps bound
    let now = t.env.ledger().timestamp();
    cex.set(&usdc, &98_500_000_000_000, &now);
    assert_eq!(reserve(&t, o), Error::Depegged as u32);
    assert_eq!(code(t.ramp.try_fair_price(&symbol_short!("USD"))), Error::Depegged as u32);
    let sealed = Bytes::from_slice(&t.env, b"s");
    let r = t.ramp.try_create_offer(&t.seller, &USDC_UNIT, &symbol_short!("EUR"), &PRICE, &symbol_short!("wise"), &payee_hash(&t.env, "p"), &sealed, &open_terms());
    assert_eq!(code(r), Error::Depegged as u32);
    // 0.995 is inside the bound
    cex.set(&usdc, &99_500_000_000_000, &now);
    assert_eq!(reserve(&t, o), 0);

    // RedStone stops updating: a day later it is stale, one fresh source is short of the quorum
    let i = t.ramp.signal_intent(&t.buyer, &t.buyer, &o, &(10 * USDC_UNIT), &None, &None);
    rs.set(&feed(&t.env, "USDC"), &100_000_000, &(now - 86_401));
    assert_eq!((reserve(&t, o), t.ramp.price_sources(&usdc)), (Error::OracleQuorum as u32, 1));
    // a buyer who already paid is not held hostage: the price was fixed at reservation
    t.ramp.fulfill(&i, &sign(&t.env, &t.sk, &context(i, "9.30", "seller-wise-42", "EUR", "peg-1", now * 1000), now as u32));
    assert_eq!(t.usdc.balance(&t.buyer), net(10 * USDC_UNIT));

    // missing: RedStone has no such feed. Quorum 1 accepts the one source left
    rs.unset(&feed(&t.env, "USDC"));
    assert_eq!(reserve(&t, o), Error::OracleQuorum as u32);
    t.ramp.set_guard(&usdc, &Some(peg_guard(&t, &rs.address, &cex.address, 1)));
    assert_eq!((reserve(&t, o), t.ramp.price_sources(&usdc)), (0, 1));
    // and with the guard removed, nothing is checked
    cex.unset(&usdc);
    assert_eq!(reserve(&t, o), Error::OracleQuorum as u32);
    t.ramp.set_guard(&usdc, &None);
    assert_eq!((reserve(&t, o), t.ramp.guard(&usdc)), (0, None));
}

#[test]
fn eur_is_cross_checked_against_a_second_pipeline() {
    let t = setup();
    let o = offer(&t);
    let eur = symbol_short!("EUR");
    let (_, cex) = extra_sources(&t);
    let g = |quorum| Guard { sources: vec![&t.env, Source::Reflector(cex.address.clone(), symbol_short!("EURC"))], quorum, max_age: 86_400, max_div_bps: 200 };
    t.ramp.set_guard(&eur, &Some(g(2)));
    // Reflector FX 1.08 and Reflector CEX EURC 1.08 agree: two sources back EUR
    assert_eq!((reserve(&t, o), t.ramp.price_sources(&eur)), (0, 2));
    // EURC at 1.11 is 278 bps away from the FX feed
    let now = t.env.ledger().timestamp();
    cex.set(&symbol_short!("EURC"), &111_000_000_000_000, &now);
    assert_eq!(reserve(&t, o), Error::OracleDiverged as u32);
    assert_eq!(code(t.ramp.try_fair_price(&eur)), Error::OracleDiverged as u32);
    // other corridors keep their single source
    assert_eq!((t.ramp.fair_price(&symbol_short!("GBP")), t.ramp.price_sources(&symbol_short!("GBP"))), (8_000_000, 1));
    // stale second source: refused at quorum 2, ignored at quorum 1
    cex.set(&symbol_short!("EURC"), &111_000_000_000_000, &(now - 86_401));
    assert_eq!(reserve(&t, o), Error::OracleQuorum as u32);
    t.ramp.set_guard(&eur, &Some(g(1)));
    assert_eq!((reserve(&t, o), t.ramp.price_sources(&eur)), (0, 1));

    // a guard that can never be met, or checks nothing, is refused
    for bad in [g(0), g(3), Guard { sources: Vec::new(&t.env), ..g(1) }, Guard { max_div_bps: 0, ..g(1) }] {
        assert_eq!(code(t.ramp.try_set_guard(&eur, &Some(bad))), Error::BadAmount as u32);
    }
}

// ---- v1.5: muxed payout (CAP-67 / CAP-84) ----

#[test]
fn a_buyer_can_have_the_usdc_paid_to_a_muxed_address() {
    use soroban_sdk::testutils::{Events as _, MuxedAddress as _};
    let t = setup();
    let o = offer(&t);
    // an exchange's deposit contract and the buyer's deposit tag there: a W... address
    let exchange = Address::generate(&t.env);
    let to = MuxedAddress::new(exchange.clone(), 777_123);
    let i = t.ramp.signal_intent(&t.buyer, &t.buyer, &o, &(10 * USDC_UNIT), &None, &None);
    t.ramp.set_payout(&i, &to);
    assert_eq!(t.env.auths()[0].0, t.buyer, "the recipient signs for it");
    assert_eq!(t.ramp.payout(&i), Some(to.to_strkey()));
    let now = t.env.ledger().timestamp();
    t.ramp.fulfill(&i, &sign(&t.env, &t.sk, &context(i, "9.30", "seller-wise-42", "EUR", "mux-1", now * 1000), now as u32));
    // the SAC's transfer event carries the tag, so the exchange can credit the buyer
    let ev = t.env.events().all().filter_by_contract(&t.usdc.address);
    assert!(ev.events().iter().any(|e| format!("{:?}", e.body).contains("to_muxed_id") && format!("{:?}", e.body).contains("U64(777123)")));
    assert_eq!((t.usdc.balance(&exchange), t.usdc.balance(&t.buyer)), (net(10 * USDC_UNIT), 0));
    assert_eq!(t.ramp.payout(&i), None, "cleared with the intent");

    // an M... account that cannot hold USDC (no trustline): the recipient is paid instead
    let j = t.ramp.signal_intent(&t.buyer, &t.buyer, &o, &(10 * USDC_UNIT), &None, &None);
    t.ramp.set_payout(&j, MuxedAddress::generate(&t.env));
    t.ramp.fulfill(&j, &sign(&t.env, &t.sk, &context(j, "9.30", "seller-wise-42", "EUR", "mux-2", now * 1000), now as u32));
    assert_eq!(t.usdc.balance(&t.buyer), net(10 * USDC_UNIT));

    // not for a remittance, whose USDC becomes a cash-out offer
    let onward = Onward { currency: symbol_short!("GBP"), provider: symbol_short!("wise"), payee_hash: payee_hash(&t.env, "g"), payee_box: Bytes::from_slice(&t.env, b"s") };
    let k = t.ramp.signal_intent(&t.buyer, &t.buyer, &o, &USDC_UNIT, &None, &Some(onward));
    assert_eq!(code(t.ramp.try_set_payout(&k, &to)), Error::BadAmount as u32);
}

// ---- v1.5: the fuzz harness, on stable Rust ----

/// Plays the cargo-fuzz harness (src/harness.rs) from seeded pseudo-random bytes, so `cargo test`
/// checks its invariants on every platform; libFuzzer explores further in CI (fuzz/).
#[test]
fn fuzz_harness_holds_its_invariants_on_seeded_runs() {
    let (mut intents, mut settled, mut refused, mut muxed, mut partials, mut reversals, mut rail, mut halts) = (0, 0, 0, 0, 0, 0, 0, 0);
    // SEEDS=<from>..<to> plays others, in a computer without cargo-fuzz
    let seeds = std::env::var("SEEDS").ok().and_then(|s| s.split_once("..").map(|(a, b)| a.parse().unwrap()..b.parse().unwrap())).unwrap_or(0..24u64);
    for seed in seeds {
        let mut r = Lcg(seed);
        let bytes: std::vec::Vec<u8> = (0..2_000).map(|_| r.next() as u8).collect();
        let w = harness::run(&bytes);
        intents += w.ramp.intent_count();
        settled += w.ramp.totals().settled;
        refused += w.oracle_refusals;
        muxed += w.muxed_payouts;
        partials += w.partials;
        reversals += w.reversals;
        rail += w.rail_refusals;
        halts += w.halts;
    }
    std::println!("harness: {intents} intents, {settled} settled, {refused} refused by the oracle guard, {muxed} paid to a muxed address, {partials} in part, {reversals} reversed, {rail} refused by the rail guard, {halts} canaries taken");
    // the runs must reach the paths, not only fail calls
    if std::env::var("SEEDS").is_ok() {
        return; // a few seeds need not reach every path
    }
    assert!(intents > 30 && settled > 20 && refused > 0 && muxed > 0 && partials > 0 && reversals > 0 && rail > 0 && halts > 0);
}

// ---- v1.6 ----

#[test]
fn a_rails_history_raises_the_limit_on_that_rail_only() {
    let t = setup();
    t.ramp.set_provider(&symbol_short!("paypal"), &spec(&t.env, &[&t.sk], 1));
    let (o, now) = (offer(&t), t.env.ledger().timestamp());
    let i = t.ramp.signal_intent(&t.buyer, &t.buyer, &o, &(10 * USDC_UNIT), &None, &None);
    t.ramp.fulfill(&i, &sign(&t.env, &t.sk, &context(i, "9.30", "seller-wise-42", "EUR", "1", now * 1000), now as u32));
    assert_eq!(t.ramp.rail_limit(&t.buyer, &symbol_short!("wise")), 200 * USDC_UNIT);
    assert_eq!(t.ramp.rail_limit(&t.buyer, &symbol_short!("paypal")), 100 * USDC_UNIT);
    t.ramp.set_rail_risk(&symbol_short!("paypal"), &5_000);
    assert_eq!(t.ramp.rail_limit(&t.buyer, &symbol_short!("paypal")), 50 * USDC_UNIT);
}

#[test]
fn attestors_with_their_own_sessions_reach_the_threshold_together() {
    let t = setup();
    let (a2, rogue) = (SigningKey::from_slice(&[8u8; 32]).unwrap(), SigningKey::from_slice(&[9u8; 32]).unwrap());
    t.ramp.set_provider(&symbol_short!("wise"), &spec(&t.env, &[&t.sk, &a2], 2));
    let o = offer(&t);
    let i = t.ramp.signal_intent(&t.buyer, &t.buyer, &o, &(10 * USDC_UNIT), &None, &None);
    let now = t.env.ledger().timestamp();
    let c = context(i, "9.30", "seller-wise-42", "EUR", "1", now * 1000);
    // each signs at its own second, so the two digests differ and one Proof cannot hold both
    let (p1, p2) = (sign(&t.env, &t.sk, &c, now as u32), sign(&t.env, &a2, &c, now as u32 + 3));
    let go = |ps: &[Proof]| code(t.ramp.try_fulfill_multi(&i, &Vec::from_slice(&t.env, ps)));
    assert_eq!(go(&[]), Error::UnknownAttestor as u32);
    assert_eq!(go(&[p1.clone()]), Error::UnknownAttestor as u32);
    assert_eq!(go(&[p1.clone(), sign(&t.env, &t.sk, &c, now as u32 + 3)]), Error::UnknownAttestor as u32); // the same one twice
    assert_eq!(go(&[p1.clone(), p2.clone(), sign(&t.env, &rogue, &c, now as u32)]), Error::UnknownAttestor as u32);
    let other = context(i, "9.30", "seller-wise-42", "EUR", "2", now * 1000);
    assert_eq!(go(&[p1.clone(), sign(&t.env, &a2, &other, now as u32)]), Error::ClaimIdentifierMismatch as u32);
    t.ramp.fulfill_multi(&i, &vec![&t.env, p1, p2]);
    assert_eq!(t.usdc.balance(&t.buyer), net(10 * USDC_UNIT));
}

#[test]
fn an_underpaid_order_releases_the_share_that_was_paid() {
    let t = setup();
    let o = offer(&t);
    let i = t.ramp.signal_intent(&t.buyer, &t.buyer, &o, &(10 * USDC_UNIT), &None, &None);
    let now = t.env.ledger().timestamp();
    let pay = |amount: &str, pid: &str| sign(&t.env, &t.sk, &context(i, amount, "seller-wise-42", "EUR", pid, now * 1000), now as u32);
    // fulfill still refuses it, and so does a payment under half of what is due
    assert_eq!(code(t.ramp.try_fulfill(&i, &pay("6.20", "1"))), Error::AmountTooLow as u32);
    assert_eq!(code(t.ramp.try_fulfill_partial(&i, &pay("4.64", "1"))), Error::AmountTooLow as u32);
    t.ramp.fulfill_partial(&i, &pay("6.20", "1"));
    let auths = t.env.auths();
    assert_eq!(auths[0].0, t.buyer, "only the order's caller may end it short");
    let part = 10 * USDC_UNIT * 620 / 930;
    assert_eq!(t.usdc.balance(&t.buyer), part - 10 * USDC_UNIT * 25 / 10_000 * part / (10 * USDC_UNIT));
    let of = t.ramp.offer(&o);
    assert_eq!((of.available, of.locked, of.sold), (100 * USDC_UNIT - part, 0, part));
    assert_eq!(t.ramp.rail_limit(&t.buyer, &symbol_short!("wise")), 100 * USDC_UNIT);
    // that transfer is spent
    let j = t.ramp.signal_intent(&t.buyer, &t.buyer, &o, &(5 * USDC_UNIT), &None, &None);
    assert_eq!(fulfill_err(&t, j, &context(j, "6.20", "seller-wise-42", "EUR", "1", now * 1000)), Error::PaymentAlreadyUsed as u32);
}

fn reversal(t: &T, i: u64, pid: &str, sk: &SigningKey) -> Proof {
    let now = t.env.ledger().timestamp();
    let c = context(i, "9.30", "seller-wise-42", "EUR", pid, now * 1000).replace(r#""contextMessage":""#, r#""contextMessage":"reversal:"#);
    sign(&t.env, sk, &c.replace(PHASH, "0xrev"), now as u32)
}

#[test]
fn a_reversed_payment_blocks_the_buyer_until_they_repay() {
    let t = setup();
    let wise = symbol_short!("wise");
    let mut rs = spec(&t.env, &[&t.sk], 1);
    rs.provider_hash = Bytes::from_slice(&t.env, b"0xrev");
    let o = offer(&t);
    let now = t.env.ledger().timestamp();
    let i = t.ramp.signal_intent(&t.buyer, &t.buyer, &o, &(10 * USDC_UNIT), &None, &None);
    let paid = sign(&t.env, &t.sk, &context(i, "9.30", "seller-wise-42", "EUR", "77", now * 1000), now as u32);
    t.ramp.set_reversal(&wise, &rs);
    assert_eq!(code(t.ramp.try_prove_reversal(&i, &reversal(&t, i, "77", &t.sk))), Error::NotFound as u32); // not settled yet
    t.ramp.fulfill(&i, &paid);
    // the payment claim itself, another payment, another order's claim, and a stranger's signature
    assert_eq!(code(t.ramp.try_prove_reversal(&i, &paid)), Error::WrongProvider as u32);
    assert_eq!(code(t.ramp.try_prove_reversal(&i, &reversal(&t, i, "78", &t.sk))), Error::WrongIntent as u32);
    assert_eq!(code(t.ramp.try_prove_reversal(&i, &reversal(&t, i + 1, "77", &t.sk))), Error::WrongIntent as u32);
    let rogue = SigningKey::from_slice(&[9u8; 32]).unwrap();
    assert_eq!(code(t.ramp.try_prove_reversal(&i, &reversal(&t, i, "77", &rogue))), Error::UnknownAttestor as u32);

    let (before, pool) = (t.usdc.balance(&t.seller), t.ramp.insurance());
    t.ramp.prove_reversal(&i, &reversal(&t, i, "77", &t.sk));
    // insurance pays the seller only what the seller's own sales put in
    assert_eq!((t.usdc.balance(&t.seller) - before, t.ramp.insurance()), (pool, 0));
    assert_eq!(code(t.ramp.try_signal_intent(&t.buyer, &t.buyer, &o, &USDC_UNIT, &None, &None)), Error::Reversed as u32);
    assert_eq!(code(t.ramp.try_prove_reversal(&i, &reversal(&t, i, "77", &t.sk))), Error::NotFound as u32); // once

    StellarAssetClient::new(&t.env, &t.usdc.address).mint(&t.buyer, &USDC_UNIT);
    let before = t.usdc.balance(&t.seller);
    t.ramp.repay_reversal(&t.buyer, &i);
    assert_eq!(t.usdc.balance(&t.seller) - before, 10 * USDC_UNIT);
    assert_eq!(code(t.ramp.try_repay_reversal(&t.buyer, &i)), Error::NotFound as u32);
    t.ramp.signal_intent(&t.buyer, &t.buyer, &o, &USDC_UNIT, &None, &None);
}

#[test]
fn a_reversal_must_come_within_its_window() {
    let t = setup();
    let mut rs = spec(&t.env, &[&t.sk], 1);
    rs.provider_hash = Bytes::from_slice(&t.env, b"0xrev");
    t.ramp.set_reversal(&symbol_short!("wise"), &rs);
    let (o, now) = (offer(&t), t.env.ledger().timestamp());
    let i = t.ramp.signal_intent(&t.buyer, &t.buyer, &o, &USDC_UNIT, &None, &None);
    t.ramp.fulfill(&i, &sign(&t.env, &t.sk, &context(i, "0.93", "seller-wise-42", "EUR", "5", now * 1000), now as u32));
    t.env.ledger().set_timestamp(now + 90 * 86_400 + 1);
    assert_eq!(code(t.ramp.try_prove_reversal(&i, &reversal(&t, i, "5", &t.sk))), Error::IntentExpired as u32);
}

#[contract]
struct MockMultiEscrow;
#[contractimpl]
impl MockMultiEscrow {
    pub fn __constructor(env: Env, e: crate::tw::TwMultiEscrow) {
        env.storage().instance().set(&0u32, &e);
    }
    pub fn get_escrow(env: Env) -> crate::tw::TwMultiEscrow {
        env.storage().instance().get(&0u32).unwrap()
    }
    pub fn resolve_milestone_dispute(env: Env, dispute_resolver: Address, milestone_index: u32, trustless_work_address: Address, distributions: Map<Address, i128>) {
        dispute_resolver.require_auth();
        let _ = trustless_work_address;
        let mut e = Self::get_escrow(env.clone());
        let mut m = e.milestones.get(milestone_index).unwrap();
        assert!(m.flags.disputed && !m.flags.resolved && e.roles.dispute_resolver == dispute_resolver);
        m.flags.resolved = true;
        e.milestones.set(milestone_index, m);
        env.storage().instance().set(&0u32, &e);
        for (to, amount) in distributions.iter() {
            token::Client::new(&env, &e.trustline.address).transfer(&env.current_contract_address(), &to, &amount);
        }
    }
}

#[test]
fn each_milestone_is_paid_proven_and_resolved_on_its_own() {
    let t = setup();
    t.ramp.set_tw_platform(&Address::generate(&t.env));
    let s = |v: &str| soroban_sdk::String::from_str(&t.env, v);
    let (buyer, a) = (Address::generate(&t.env), Address::generate(&t.env));
    let ms = |disputed: bool| crate::tw::TwMultiMilestone { amount: 25 * USDC_UNIT, description: s("d"), evidence: s(""), flags: crate::tw::TwMilestoneFlags { approved: false, disputed, released: false, resolved: false }, receiver: buyer.clone(), status: s("") };
    let e = crate::tw::TwMultiEscrow {
        description: s("d"), engagement_id: s(&format!("titian:{}", strkey(&t.seller))), milestones: vec![&t.env, ms(true), ms(true), ms(false)], platform_fee: 25, receiver_memo: 0,
        roles: crate::tw::TwMultiRoles { approver: a.clone(), dispute_resolver: t.ramp.address.clone(), platform: a.clone(), release_signer: a.clone(), service_provider: a },
        title: s("t"), trustline: crate::tw::TwTrustline { address: t.usdc.address.clone() },
    };
    let esc = t.env.register(MockMultiEscrow, (e,));
    StellarAssetClient::new(&t.env, &t.usdc.address).mint(&esc, &(75 * USDC_UNIT));
    for k in 0..3u32 {
        t.ramp.register_milestone(&t.seller, &esc, &k, &symbol_short!("wise"), &payee_hash(&t.env, "seller-wise-42"), &symbol_short!("EUR"), &2_500);
    }
    let now = t.env.ledger().timestamp();
    let proof = |msg: &str, pid: &str| sign(&t.env, &t.sk, &context(0, "25.00", "seller-wise-42", "EUR", pid, now * 1000).replace(r#""contextMessage":"0""#, &format!(r#""contextMessage":"{msg}""#)), now as u32);
    let id = format!("{}:{}", strkey(&esc), strkey(&t.seller));
    // a proof for another tranche, or for the whole escrow, does not pay this one
    assert_eq!(code(t.ramp.try_prove_milestone(&t.seller, &esc, &0, &proof(&format!("{id}:1"), "1"))), Error::WrongIntent as u32);
    assert_eq!(code(t.ramp.try_prove_milestone(&t.seller, &esc, &0, &proof(&id, "1"))), Error::WrongIntent as u32);
    t.ramp.prove_milestone(&t.seller, &esc, &0, &proof(&format!("{id}:0"), "1"));
    assert_eq!(code(t.ramp.try_prove_milestone(&t.seller, &esc, &1, &proof(&format!("{id}:1"), "1"))), Error::PaymentAlreadyUsed as u32);
    // frozen: the paid tranche goes to the buyer, the unpaid one back to the seller after a day
    t.ramp.resolve_milestone(&t.seller, &esc, &0);
    assert_eq!(t.usdc.balance(&buyer), 25 * USDC_UNIT);
    assert_eq!(code(t.ramp.try_resolve_milestone(&t.seller, &esc, &1)), Error::IntentNotExpired as u32);
    t.env.ledger().set_timestamp(now + 86_400);
    let before = t.usdc.balance(&t.seller);
    t.ramp.resolve_milestone(&t.seller, &esc, &1);
    assert_eq!(t.usdc.balance(&t.seller) - before, 25 * USDC_UNIT);
    assert_eq!(code(t.ramp.try_resolve_milestone(&t.seller, &esc, &2)), Error::NotDisputed as u32); // not frozen
    assert_eq!(code(t.ramp.try_resolve_milestone(&t.seller, &esc, &1)), Error::NotDisputed as u32); // done
}

// ---- v1.8: nobody picks their jurors ----

/// A buyer who is a contract. `open` disputes its own order and reverts unless the attacker's
/// juror sits on the panel, so a failed try costs only a network fee and can be repeated.
#[contract]
struct Grinder;
#[contractimpl]
impl Grinder {
    pub fn open(env: Env, ramp: Address, intent: u64, friends: Vec<Address>) {
        let r = RampClient::new(&env, &ramp);
        r.dispute(&env.current_contract_address(), &intent);
        let p = r.panel(&intent);
        assert!(friends.iter().filter(|f| p.contains(f)).count() >= 2, "bad draw, revert");
    }
}

/// `n` staked jurors, past their warm-up.
fn pool_of(t: &T, n: u32) -> std::vec::Vec<Address> {
    let sac = StellarAssetClient::new(&t.env, &t.usdc.address);
    let js: std::vec::Vec<Address> = (0..n)
        .map(|_| {
            let a = Address::generate(&t.env);
            sac.mint(&a, &(10 * USDC_UNIT));
            t.ramp.join_panel(&a, &(10 * USDC_UNIT));
            a
        })
        .collect();
    t.env.ledger().set_timestamp(t.env.ledger().timestamp() + JUROR_WARMUP);
    js
}

#[test]
fn a_disputer_cannot_retry_until_its_friends_are_drawn() {
    let t = setup();
    let js = pool_of(&t, 12);
    let g = t.env.register(Grinder, ());
    let gc = GrinderClient::new(&t.env, &g);
    let o = offer(&t);
    // each pair of friends in turn, on a fresh order: how many tries until both are seated
    let tries: std::vec::Vec<Option<u32>> = (0..6)
        .map(|k| {
            let i = t.ramp.signal_intent(&g, &g, &o, &(5 * USDC_UNIT), &None, &None);
            let friends = vec![&t.env, js[2 * k].clone(), js[2 * k + 1].clone()];
            let n = (1..=150).find(|_| gc.try_open(&t.ramp.address, &i, &friends).is_ok());
            t.ramp.seller_release(&i);
            n
        })
        .collect();
    assert!(tries.iter().all(|n| n.is_none()), "tries until both friends (2 of 3 votes) were seated: {tries:?}");
}

/// A disputed 20 USDC order with 12 staked jurors, waiting for its beacon round.
fn waiting() -> (T, std::vec::Vec<Address>, u64, Draw) {
    let t = setup();
    let js = pool_of(&t, 12);
    let o = offer(&t);
    let i = t.ramp.signal_intent(&t.buyer, &t.buyer, &o, &(20 * USDC_UNIT), &None, &None);
    t.ramp.dispute(&t.buyer, &i);
    let d = t.ramp.pending_draw(&i).unwrap();
    (t, js, i, d)
}

#[test]
fn jurors_come_from_a_beacon_round_nobody_had_seen() {
    let (t, js, i, d) = waiting();
    assert!(crate::beacon::published_at(d.round) >= t.env.ledger().timestamp() + 27);
    assert!(t.ramp.panel(&i).is_empty());
    // another round's signature, and a made-up point, are refused
    assert_eq!(code(t.ramp.try_draw_jurors(&i, &beacon_sig(&t.env, d.round + 1))), Error::BadBeacon as u32);
    assert!(t.ramp.try_draw_jurors(&i, &BytesN::from_array(&t.env, &[0u8; 96])).is_err());
    t.ramp.draw_jurors(&i, &beacon_sig(&t.env, d.round));
    let p = t.ramp.panel(&i);
    assert_eq!(p.len(), 3);
    // the drawn three hold a case, everyone else is free again
    for j in &js {
        assert_eq!(t.ramp.juror(j).unwrap().cases, p.contains(j) as u32);
    }
    // drawn once, for good
    assert_eq!(code(t.ramp.try_draw_jurors(&i, &beacon_sig(&t.env, d.round))), Error::NotFound as u32);
}

#[test]
fn the_pool_cannot_change_between_dispute_and_draw() {
    let (t, js, i, d) = waiting();
    // leaving could steer a draw whose beacon is already public
    assert_eq!(code(t.ramp.try_leave_panel(&js[0])), Error::JurorBusy as u32);
    let late = Address::generate(&t.env);
    StellarAssetClient::new(&t.env, &t.usdc.address).mint(&late, &(500 * USDC_UNIT));
    t.ramp.join_panel(&late, &(500 * USDC_UNIT));
    t.env.ledger().set_timestamp(t.env.ledger().timestamp() + JUROR_WARMUP);
    t.ramp.draw_jurors(&i, &beacon_sig(&t.env, d.round));
    assert!(!t.ramp.panel(&i).contains(&late));
}

#[test]
fn an_order_that_ends_before_the_draw_frees_its_jurors() {
    let (t, js, i, _) = waiting();
    t.ramp.seller_release(&i);
    assert_eq!(t.ramp.pending_draw(&i), None);
    t.ramp.leave_panel(&js[0]);
}

#[test]
fn a_silent_beacon_falls_back_to_the_standing_arbiters_after_a_day() {
    let (t, js, i, d) = waiting();
    assert_eq!(code(t.ramp.try_draw_fallback(&i)), Error::DrawNotOpen as u32);
    t.env.ledger().set_timestamp(crate::beacon::published_at(d.round) + 86_401);
    t.ramp.draw_fallback(&i);
    assert_eq!(t.ramp.panel(&i), vec![&t.env, t.admin.clone()]);
    t.ramp.leave_panel(&js[0]);
}

/// drand quicknet's own key and its published round 1000.
#[test]
fn accepts_a_real_drand_quicknet_signature() {
    let env = Env::default();
    let b = |s: &str| -> std::vec::Vec<u8> { (0..s.len() / 2).map(|k| u8::from_str_radix(&s[2 * k..2 * k + 2], 16).unwrap()).collect() };
    let pk: [u8; 192] = b("03cf0f2896adee7eb8b5f01fcad3912212c437e0073e911fb90022d3e760183c8c4b450b6a0a6c3ac6a5776a2d1064510d1fec758c921cc22b0e17e63aaf4bcb5ed66304de9cf809bd274ca73bab4af5a6e9c76a4bc09e76eae8991ef5ece45a01a714f2edb74119a2f2b0d5a7c75ba902d163700a61bc224ededd8e63aef7be1aaf8e93d7a9718b047ccddb3eb5d68b0e5db2b6bfbb01c867749cadffca88b36c24f3012ba09fc4d3022c5c37dce0f977d3adb5d183c7477c442b1f04515273").try_into().unwrap();
    let sig: [u8; 96] = b("144679b9a59af2ec876b1a6b1ad52ea9b1615fc3982b19576350f93447cb1125e342b73a8dd2bacbe47e4b6b63ed5e3911f92e4521ef54f047b64b85fa98db2d46f0f44add1f60b93f8a0dbddd63b34f238657c2d93aed18b90bddd60a01b6d2").try_into().unwrap();
    let (pk, sig) = (BytesN::from_array(&env, &pk), BytesN::from_array(&env, &sig));
    assert!(crate::beacon::verify(&env, &pk, 1000, &sig));
    assert!(!crate::beacon::verify(&env, &pk, 1001, &sig));
    assert_eq!(crate::beacon::published_at(1000), 1_692_803_367 + 999 * 3);
}

// ---- v1.8: rail alarm, hourly cap, admin handover, price manager ----

fn paid(t: &T, i: u64, pid: &str) -> Proof {
    let it = t.ramp.intent(&i);
    let due = format!("{}.{:02}", it.fiat_due / 100, it.fiat_due % 100);
    sign(&t.env, &t.sk, &context(i, &due, "seller-wise-42", "EUR", pid, it.created * 1000), it.created as u32)
}

#[test]
fn a_forged_proof_on_the_canary_stops_new_orders_on_that_rail_only() {
    let t = setup();
    t.ramp.set_provider(&symbol_short!("other"), &spec(&t.env, &[&t.sk], 1));
    let (canary, o, other) = (offer(&t), offer(&t), offer_on(&t, "other"));
    let wise = symbol_short!("wise");
    t.ramp.set_rail_guard(&wise, &0, &Some(canary));
    let b = Address::generate(&t.env);
    let open = t.ramp.signal_intent(&b, &b, &o, &USDC_UNIT, &None, &None);
    // an ordinary settlement does not trip it, nor does the canary's seller releasing by hand
    let i = t.ramp.signal_intent(&t.buyer, &t.buyer, &o, &USDC_UNIT, &None, &None);
    t.ramp.fulfill(&i, &paid(&t, i, "a"));
    let i = t.ramp.signal_intent(&t.buyer, &t.buyer, &canary, &USDC_UNIT, &None, &None);
    t.ramp.seller_release(&i);
    assert!(!t.ramp.rail_halted(&wise));

    let i = t.ramp.signal_intent(&t.buyer, &t.buyer, &canary, &USDC_UNIT, &None, &None);
    t.ramp.fulfill(&i, &paid(&t, i, "b"));
    assert!(t.ramp.rail_halted(&wise));
    assert_eq!(code(t.ramp.try_signal_intent(&t.buyer, &t.buyer, &o, &USDC_UNIT, &None, &None)), Error::RailHalted as u32);
    // other rails go on, and a buyer who already reserved is still paid for a valid proof
    t.ramp.signal_intent(&t.buyer, &t.buyer, &other, &USDC_UNIT, &None, &None);
    t.ramp.fulfill(&open, &paid(&t, open, "c"));

    t.ramp.resume_rail(&wise);
    let b2 = Address::generate(&t.env);
    t.ramp.signal_intent(&b2, &b2, &o, &USDC_UNIT, &None, &None);
}

#[test]
fn a_rail_reserves_no_more_than_its_hourly_cap() {
    let t = setup();
    let o = offer(&t);
    t.ramp.set_rail_guard(&symbol_short!("wise"), &(30 * USDC_UNIT), &None);
    let go = |amt: i128| {
        let b = Address::generate(&t.env);
        t.ramp.try_signal_intent(&b, &b, &o, &(amt * USDC_UNIT), &None, &None)
    };
    assert!(go(20).is_ok());
    assert_eq!(code(go(11)), Error::RailCap as u32);
    assert!(go(10).is_ok());
    t.env.ledger().set_timestamp(t.env.ledger().timestamp() + 3_600);
    assert!(go(11).is_ok());
}

#[test]
fn the_admin_role_moves_to_a_new_address() {
    let t = setup();
    let new = Address::generate(&t.env);
    t.ramp.set_admin(&new);
    let signers: std::vec::Vec<_> = t.env.auths().into_iter().map(|a| a.0).collect();
    assert!(signers.contains(&t.admin) && signers.contains(&new), "both keys sign, so a typo cannot lose the role");
    assert_eq!(t.ramp.config().admin, new);
}

#[test]
fn a_manager_moves_the_price_only_above_the_sellers_floor() {
    let t = setup();
    let o = offer(&t);
    let m = Address::generate(&t.env);
    assert_eq!(code(t.ramp.try_manage_premium(&o, &0)), Error::NotFound as u32);
    t.ramp.set_manager(&o, &Some(Manager { who: m.clone(), min_premium_bps: -50 }));
    t.ramp.manage_premium(&o, &100);
    assert_eq!(t.env.auths()[0].0, m);
    assert_eq!(t.ramp.offer(&o).premium_bps, Some(100));
    assert_eq!(code(t.ramp.try_manage_premium(&o, &-51)), Error::PriceOutOfBand as u32);
    assert_eq!(code(t.ramp.try_manage_premium(&o, &301)), Error::PriceOutOfBand as u32);
    t.ramp.set_manager(&o, &None);
    assert_eq!(code(t.ramp.try_manage_premium(&o, &0)), Error::NotFound as u32);
}

/// The largest pool must still open a dispute and draw within testnet's per-transaction limits
/// (400M instructions, 200 written entries when this was written).
#[test]
fn a_full_pool_draws_within_network_limits() {
    let t = setup();
    pool_of(&t, MAX_POOL);
    let o = offer(&t);
    let i = t.ramp.signal_intent(&t.buyer, &t.buyer, &o, &(20 * USDC_UNIT), &None, &None);
    t.ramp.dispute(&t.buyer, &i);
    let a = t.env.cost_estimate().resources();
    let sig = beacon_sig(&t.env, t.ramp.pending_draw(&i).unwrap().round);
    t.ramp.draw_jurors(&i, &sig);
    let b = t.env.cost_estimate().resources();
    std::println!("dispute {a:?}\ndraw {b:?}");
    for r in [a, b] {
        assert!(r.instructions < 200_000_000 && r.write_entries < 100);
    }
}

/// "I paid" needs no proof while nobody objects; once the seller does, a proof still settles it.
#[test]
fn a_disputed_i_paid_is_settled_by_a_proof() {
    let t = setup();
    let o = offer(&t);
    t.ramp.set_optimistic(&o, &3_600);
    let i = t.ramp.signal_intent(&t.buyer, &t.buyer, &o, &(10 * USDC_UNIT), &None, &None);
    t.ramp.claim_paid(&t.buyer, &i);
    t.ramp.dispute(&t.seller, &i);
    assert_eq!(code(t.ramp.try_finalize(&i)), Error::Disputed as u32);
    t.ramp.fulfill(&i, &paid(&t, i, "late"));
    assert_eq!(t.usdc.balance(&t.buyer), net(10 * USDC_UNIT));
}

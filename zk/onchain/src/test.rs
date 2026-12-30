extern crate std;
use super::*;
use std::{fs, println};
use soroban_sdk::testutils::EnvTestConfig;

struct Case { env: Env, vk: Bytes, masked: std::vec::Vec<u8>, hints: Bytes, hashes: BytesN<64>, zk: Bytes }
fn case() -> Case {
    let env = Env::new_with_config(EnvTestConfig { capture_snapshot_at_drop: false });
    let f = |n: &str| fs::read(std::format!("{}/../out/{n}.bin", env!("CARGO_MANIFEST_DIR"))).expect("run the prover first");
    let b = |n: &str| Bytes::from_slice(&env, &f(n));
    Case { vk: b("vk"), masked: f("masked"), hints: b("hints"), hashes: b("hashes").try_into().unwrap(), zk: b("proof"), env: env.clone() }
}
/// None if refused.
fn run(c: &Case) -> Option<[u8; 32]> {
    let env = &c.env;
    let id = match std::env::var("WASM") { Ok(p) => env.register(fs::read(p).unwrap().as_slice(), ()), _ => env.register(Private, ()) };
    env.cost_estimate().budget().reset_unlimited();
    let end = c.masked.iter().rposition(|b| *b == b'}').unwrap() + 1;
    let from = c.masked[..end].iter().rposition(|b| *b == b'\n').unwrap() + 1;
    let span = if c.vk.len() < 5_000 { 1 } else { 2 };
    let b = |s: &[u8]| Bytes::from_slice(env, s);
    let r = PrivateClient::new(env, &id).try_check(&c.vk, &span, &b(&c.masked), &c.hints, &(from as u32, (end - from) as u32), &b(b"payee"), &b(b"paymentId"), &c.hashes, &c.zk);
    r.ok().map(|v| v.unwrap().to_array())
}

#[test]
fn takes_the_proof_and_rebuilds_the_signed_hash() {
    let c = case();
    let id = run(&c).expect("accepted");
    println!("{} instructions, {} bytes of memory", c.env.cost_estimate().budget().cpu_instruction_cost(), c.env.cost_estimate().budget().memory_bytes_cost());
    // the hash of the whole text, blanks filled in
    let mut t = c.masked.clone();
    let end = t.iter().rposition(|b| *b == b'}').unwrap() + 1;
    t.truncate(end);
    let mut fill = "seller@titian.examplePAY-7Q2X9K4M1Z8B6T3R".bytes();
    if c.vk.len() < 5_000 { t.iter_mut().filter(|b| **b == HIDDEN).for_each(|b| *b = fill.next().unwrap()); assert_eq!(id, c.env.crypto().keccak256(&Bytes::from_slice(&c.env, &t)).to_array()); }
}

/// What the whole PayPal claim would cost: real text and hints, but as many made-up key points as it needs, so the pairing
/// says no at the very end. A refused call is metered the same.
#[test]
fn cost_of_the_paypal_claim() {
    let mut c = case();
    let f = |n: &str| fs::read(std::format!("{}/../out/dry/{n}.bin", env!("CARGO_MANIFEST_DIR"))).expect("run the prover with --dry first");
    let inputs = 54;
    let mut vk = c.vk.slice(0..672);
    for i in 0..=inputs { vk.append(&c.vk.slice(672 + 96 * (i % 28)..768 + 96 * (i % 28))); }
    (c.vk, c.masked, c.hints) = (vk, f("masked"), Bytes::from_slice(&c.env, &f("hints")));
    assert!(run(&c).is_none());
    println!("PayPal claim: {} instructions, {} bytes of memory, {} bytes sent", c.env.cost_estimate().budget().cpu_instruction_cost(), c.env.cost_estimate().budget().memory_bytes_cost(), c.masked.len() + c.hints.len() as usize + 384 + 64);
}

#[test]
fn refuses_everything_else() {
    // another offer's payee, another nullifier, another state, another amount in the opened block, a proof for something else
    for n in 0..5 {
        let mut c = case();
        let mut h = c.hashes.to_array();
        match n {
            0 => { h[0] ^= 1; c.hashes = BytesN::from_array(&c.env, &h); }
            1 => { h[63] ^= 1; c.hashes = BytesN::from_array(&c.env, &h); }
            2 => c.hints.set(9, c.hints.get(9).unwrap() ^ 1),
            3 => { let i = c.masked.iter().position(|b| *b == HIDDEN).unwrap() - 2; c.masked[i] ^= 1; }
            _ => { let a = c.zk.slice(0..96); let mut z = a.clone(); z.append(&c.zk.slice(96..288)); z.append(&a); c.zk = z; }
        }
        assert!(run(&c).is_none(), "case {n}");
    }
}

use ark_bls12_381::Fr;
use ark_relations::r1cs::{ConstraintSynthesizer, ConstraintSystem, SynthesisMode};
use titian_zk::{keccak::*, sample::paypal, Claim, HIDDEN};

fn claim() -> Claim { let (t, p, i, _) = paypal(); Claim::new(&t, p.as_bytes(), i.as_bytes(), [7; 32]) }
/// Counts constraints, and checks the public inputs the circuit exposes are the ones the contract would build.
fn public_of(c: Claim) -> (usize, Vec<Fr>) {
    let cs = ConstraintSystem::<Fr>::new_ref();
    cs.set_mode(SynthesisMode::Prove { construct_matrices: false });
    c.generate_constraints(cs.clone()).unwrap();
    let x = cs.borrow().unwrap().instance_assignment[1..].to_vec();
    (cs.num_constraints(), x)
}

#[test]
fn the_real_claim_fits_and_its_public_inputs_match() {
    let c = claim();
    let (payee, id) = { let (_, p, i, _) = paypal(); (p, i) };
    let shown = String::from_utf8_lossy(&c.masked).to_string();
    assert!(!shown.contains(&payee) && !shown.contains(&id));
    println!("{} blocks, opened at {:?}, ranges {:?}, {} bytes hidden", c.masked.len() / RATE, c.segments.iter().map(|s| s.first).collect::<Vec<_>>(), c.ranges, c.masked.iter().filter(|b| **b == HIDDEN).count());
    let t = std::time::Instant::now();
    let (n, x) = public_of(c.clone());
    println!("{n} constraints, {} public inputs, witness in {:?}", x.len(), t.elapsed());
    assert_eq!(x, c.public());
}

/// The circuit accepts, and exposes what the contract expects.
fn holds(c: Claim) -> bool {
    let cs = ConstraintSystem::<Fr>::new_ref();
    let expected = c.public();
    c.generate_constraints(cs.clone()).unwrap();
    let same = cs.borrow().unwrap().instance_assignment[1..] == expected;
    same && cs.is_satisfied().unwrap()
}

#[test]
fn a_changed_claim_is_refused() {
    assert!(holds(claim()));
    // a shown byte that is not the signed one: the amount, say
    let mut c = claim();
    let i = c.segments[1].shown.iter().position(|b| *b == b'"').unwrap();
    c.segments[1].shown[i] = b'9';
    assert!(!holds(c));
    // another payee filled in: the state after it is no longer the one the attestor signed
    let mut c = claim();
    let at = c.ranges[0].0;
    c.segments[1].secret[at] ^= 1;
    assert!(!holds(c));
    // a payment id used before under another nullifier
    let mut c = claim();
    c.nullifier[0] ^= 1;
    assert!(!holds(c));
}

#[test]
fn a_blank_cannot_hide_json() {
    let t = |payee: &str| format!("http\n{{}}\n{{\"extractedParameters\":{{\"amount\":\"1\",\"payee\":\"{payee}\",\"paymentId\":\"PAY123\"}},\"x\":\"{}\"}}", "z".repeat(300)).into_bytes();
    for (payee, ok) in [("a@b.example", true), ("a\",\"amount\":\"999", false), ("a\\", false), ("a\nb", false), (&"p".repeat(101), true)] {
        assert_eq!(holds(Claim::new(&t(payee), payee.as_bytes(), b"PAY123", [1; 32])), ok, "{payee}");
    }
}

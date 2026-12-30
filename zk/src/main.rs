//! Makes keys and one proof for the PayPal claim, and writes what a contract needs to check it to out/.
//! The keys come from this machine's own randomness: good for measuring, never for money.
use ark_bls12_381::{Bls12_381, Fr, G1Affine, G2Affine};
use ark_ec::AffineRepr;
use ark_ff::{BigInteger, PrimeField};
use ark_groth16::Groth16;
use ark_snark::SNARK;
use ark_std::rand::{rngs::StdRng, SeedableRng as _};
use std::{fs, time::Instant};
use titian_zk::{sample, Claim};

fn fq(x: &impl PrimeField) -> Vec<u8> { x.into_bigint().to_bytes_be() }
fn g1(p: &G1Affine) -> Vec<u8> { let (x, y) = p.xy().unwrap(); [fq(&x), fq(&y)].concat() }
fn g2(p: &G2Affine) -> Vec<u8> { let (x, y) = p.xy().unwrap(); [fq(&x.c1), fq(&x.c0), fq(&y.c1), fq(&y.c0)].concat() }

fn main() {
    let (t, p, i) = if cfg!(feature = "small") { sample::small() } else { let (t, p, i, _) = sample::paypal(); (t, p, i) };
    let c = Claim::new(&t, p.as_bytes(), i.as_bytes(), [7; 32]);
    let cs = ark_relations::r1cs::ConstraintSystem::<Fr>::new_ref();
    cs.set_mode(ark_relations::r1cs::SynthesisMode::Prove { construct_matrices: false });
    ark_relations::r1cs::ConstraintSynthesizer::generate_constraints(c.clone(), cs.clone()).unwrap();
    println!("{} constraints", cs.num_constraints());
    drop(cs);
    let dry = std::env::args().nth(1).as_deref() == Some("--dry"); // only what a contract is given, no keys or proof
    let out = if dry { "out/dry" } else { "out" };
    fs::create_dir_all(out).unwrap();
    // the text with its blanks, then what the contract cannot work out itself: per opened block run its place and the state after
    fs::write(format!("{out}/masked.bin"), &c.masked).unwrap();
    fs::write(format!("{out}/hints.bin"), c.segments.iter().flat_map(|s| [vec![s.first as u8], s.after.iter().flat_map(|l| l.to_le_bytes()).collect()].concat()).collect::<Vec<_>>()).unwrap();
    fs::write(format!("{out}/hashes.bin"), [c.commitment, c.nullifier].concat()).unwrap();
    if dry { return; }
    let mut rng = StdRng::from_entropy();
    let now = Instant::now();
    let (pk, vk) = Groth16::<Bls12_381>::circuit_specific_setup(c.clone(), &mut rng).unwrap();
    println!("setup {:?}", now.elapsed());
    let now = Instant::now();
    let proof = Groth16::<Bls12_381>::prove(&pk, c.clone(), &mut rng).unwrap();
    println!("proof {:?} on {} threads", now.elapsed(), std::thread::available_parallelism().unwrap());
    let x: Vec<Fr> = c.public();
    assert!(Groth16::<Bls12_381>::verify(&vk, &x, &proof).unwrap());
    fs::write("out/vk.bin", [g1(&vk.alpha_g1), g2(&vk.beta_g2), g2(&vk.gamma_g2), g2(&vk.delta_g2), vk.gamma_abc_g1.iter().flat_map(g1).collect()].concat()).unwrap();
    fs::write("out/proof.bin", [g1(&proof.a), g2(&proof.b), g1(&proof.c)].concat()).unwrap();
    println!("the proof verifies; {} public inputs", x.len());
}

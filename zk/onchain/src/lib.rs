//! What the escrow would run to take a private payment proof: rebuild the hash the attestor signed from the text with its
//! blanks, and check the proof that says what the blanks hide. Returns that hash; the escrow then checks the attestor's
//! signature over it as today, and reads amount, currency, time and order from the same text.
#![no_std]
use soroban_sdk::{contract, contractimpl, crypto::bls12_381::{Bls12381Fr as Fr, Bls12381G1Affine as G1, Bls12381G2Affine as G2}, Bytes, BytesN, Env, Vec};

#[allow(dead_code)]
#[path = "../../../contracts/ramp/src/proof.rs"]
mod proof;
mod keccak;
use keccak::{absorb, RATE};

const HIDDEN: u8 = 0xff;
const STATE: usize = 200;

/// Gathers the public inputs, 31 bytes to a field element, into the key's running sum.
struct Inputs { env: Env, points: Vec<G1>, scalars: Vec<Fr>, vk: Bytes }
impl Inputs {
    fn push(&mut self, bytes: &[u8]) {
        for c in bytes.chunks(31) {
            let mut be = [0u8; 32];
            for (i, b) in c.iter().enumerate() { be[31 - i] = *b; }
            let at = 672 + 96 * (self.scalars.len() as usize + 1);
            self.points.push_back(g1(&self.vk, at));
            self.scalars.push_back(Fr::from_bytes(BytesN::from_array(&self.env, &be)));
        }
    }
}
fn part<const N: usize>(b: &Bytes, at: u32) -> BytesN<N> { b.slice(at..at + N as u32).try_into().unwrap() }
fn g1(b: &Bytes, at: usize) -> G1 { G1::from_bytes(part(b, at as u32)) }
fn g2(b: &Bytes, at: usize) -> G2 { G2::from_bytes(part(b, at as u32)) }
fn lanes(b: &[u8]) -> [u64; 25] { core::array::from_fn(|i| u64::from_le_bytes(b[i * 8..i * 8 + 8].try_into().unwrap())) }
fn bytes(a: &[u64; 25]) -> [u8; STATE] { let mut o = [0; STATE]; for (i, l) in a.iter().enumerate() { o[i * 8..i * 8 + 8].copy_from_slice(&l.to_le_bytes()); } o }

#[contract]
pub struct Private;

#[contractimpl]
impl Private {
    /// `vk`: alpha, beta, gamma, delta, then one point per public input and one more. `masked`: provider \n parameters \n
    /// context, padded, blanks as 0xff. `hints`: per run of `span` opened blocks, its first block and the state after it.
    /// `context`: where the context starts, and its length. `hashes`: the offer's keccak256(salt | payee), and the nullifier.
    #[allow(clippy::too_many_arguments)]
    pub fn check(env: Env, vk: Bytes, span: u32, masked: Bytes, hints: Bytes, context: (u32, u32), payee_key: Bytes, id_key: Bytes, hashes: BytesN<64>, zk: Bytes) -> BytesN<32> {
        let (mut buf, n) = ([0u8; proof::MAX_FIELD], masked.len() as usize);
        assert!(n <= buf.len() && n % RATE == 0);
        masked.copy_into_slice(&mut buf[..n]);
        let text = &buf[..n];
        let mut x = Inputs { env: env.clone(), points: Vec::new(&env), scalars: Vec::new(&env), vk: vk.clone() };

        let (mut state, mut block, mut opened) = ([0u64; 25], 0usize, 0usize);
        let mut hint = [0u8; 1 + STATE];
        for h in 0..hints.len() / hint.len() as u32 {
            hints.slice(h * 201..h * 201 + 201).copy_into_slice(&mut hint);
            opened = hint[0] as usize;
            assert!(opened >= block);
            for b in block..opened { absorb(&mut state, &text[b * RATE..(b + 1) * RATE]); }
            block = opened + span as usize;
            x.push(&bytes(&state));
            x.push(&hint[1..]);
            x.push(&text[opened * RATE..block * RATE]);
            state = lanes(&hint[1..]);
        }
        for b in block..n / RATE { absorb(&mut state, &text[b * RATE..(b + 1) * RATE]); }

        // the blanks in the context are exactly these two values, whole
        let (from, len) = (context.0 as usize, context.1 as usize);
        let ctx = &text[from..from + len];
        assert!(text[from - 1] == b'\n' && text[from + len] & 0x7f == 1);
        let mut blanks = 0;
        for k in [&payee_key, &id_key] {
            let mut kb = [0u8; 32];
            let kb = &mut kb[..k.len() as usize];
            k.copy_into_slice(kb);
            let v = proof::json_param(ctx, kb).unwrap();
            assert!(!v.is_empty() && v.iter().all(|b| *b == HIDDEN));
            blanks += v.len();
            let at = v.as_ptr() as usize - text.as_ptr() as usize - opened * RATE;
            // small numbers, as one input each
            for q in [at, v.len()] { x.push(&(q as u32).to_le_bytes()); }
        }
        assert!(ctx.iter().filter(|b| **b == HIDDEN).count() == blanks);
        let h = hashes.to_array();
        x.push(&h[..32]);
        x.push(&h[32..]);
        assert!(vk.len() as usize == 672 + 96 * (x.scalars.len() as usize + 1));

        let bls = env.crypto().bls12_381();
        let sum = bls.g1_add(&g1(&vk, 672), &bls.g1_msm(x.points, x.scalars));
        // e(-A, B) e(alpha, beta) e(inputs, gamma) e(C, delta) == 1
        assert!(bls.pairing_check(
            Vec::from_array(&env, [-g1(&zk, 0), g1(&vk, 0), sum, g1(&zk, 288)]),
            Vec::from_array(&env, [g2(&zk, 96), g2(&vk, 96), g2(&vk, 288), g2(&vk, 480)]),
        ));
        let mut id = [0u8; 32];
        id.copy_from_slice(&bytes(&state)[..32]);
        BytesN::from_array(&env, &id)
    }
}
#[cfg(test)]
mod test;

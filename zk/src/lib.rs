//! A payment proof that hides who was paid. Reclaim's attestor signs keccak256(provider \n parameters \n context), so the
//! contract can check that signature without seeing the text. It gets the text with the payee and payment id blanked out
//! (HIDDEN bytes), hashes the public blocks itself, and this circuit proves the few blocks that hold blanks:
//!   - each blanked block, filled in, takes the hash from the public state before it to the public state after it
//!   - the payee in the context is the one the offer committed to: keccak256(salt | payee)
//!   - the nullifier is keccak256(payee | payment id), so one payment still settles one order
//!   - no blank holds a quote, a backslash or a control character, so filling it in cannot change the JSON around it
pub mod keccak;
pub mod sample;
use ark_bls12_381::Fr;
use ark_ff::{Field, PrimeField, Zero};
use ark_r1cs_std::{fields::fp::FpVar, prelude::*};
use ark_relations::r1cs::{ConstraintSynthesizer, ConstraintSystemRef, SynthesisError};
use keccak::*;

/// Never a byte of UTF-8 text.
pub const HIDDEN: u8 = 0xff;
pub const PAYEE: usize = 101; // with a 32-byte salt and the padding, one block
pub const ID: usize = 32;
/// Blocks the circuit opens in one place: a payee and the payment id after it straddle at most two.
pub const SPAN: usize = if cfg!(feature = "small") { 1 } else { 2 };
const SEG: usize = SPAN * RATE;

#[derive(Clone, Debug)]
pub struct Segment { pub first: usize, pub before: [u64; 25], pub after: [u64; 25], pub shown: Vec<u8>, pub secret: Vec<u8> }

/// Everything about one claim. `ranges`: (offset, length) of the payee and the payment id in the last segment.
#[derive(Clone, Debug)]
pub struct Claim { pub masked: Vec<u8>, pub segments: Vec<Segment>, pub ranges: [(usize, usize); 2], pub salt: [u8; 32], pub commitment: [u8; 32], pub nullifier: [u8; 32] }

fn fit<const N: usize>(s: &[u8]) -> [u8; N] { let mut v = [0; N]; v[..s.len()].copy_from_slice(s); v }
fn hash(m: &[u8]) -> [u8; 32] {
    let mut a = [0; 25];
    pad(m).chunks(RATE).for_each(|b| absorb(&mut a, b));
    std::array::from_fn(|i| a[i / 8].to_le_bytes()[i % 8])
}

impl Claim {
    /// `text`: provider \n parameters \n context. Blanks every appearance of both strings.
    pub fn new(text: &[u8], payee: &[u8], id: &[u8], salt: [u8; 32]) -> Self {
        assert!(payee.len() <= PAYEE && id.len() <= ID);
        let full = pad(text);
        let mut masked = full.clone();
        let at = |s: &[u8]| -> Vec<usize> { (0..text.len() - s.len()).filter(|&i| text[i..].starts_with(s)).collect() };
        let mut spots: Vec<usize> = vec![];
        for s in [payee, id] { for i in at(s) { masked[i..i + s.len()].fill(HIDDEN); spots.extend([i / RATE, (i + s.len() - 1) / RATE]); } }
        spots.sort();
        let mut firsts: Vec<usize> = vec![];
        for b in spots { if firsts.last().is_none_or(|f| b >= f + SPAN) { firsts.push(b.min(full.len() / RATE - SPAN)); } }
        let segments: Vec<_> = firsts.iter().map(|&first| {
            let mut before = [0; 25];
            full[..first * RATE].chunks(RATE).for_each(|b| absorb(&mut before, b));
            let (r, mut after) = (first * RATE..first * RATE + SEG, before);
            full[r.clone()].chunks(RATE).for_each(|b| absorb(&mut after, b));
            Segment { first, before, after, shown: masked[r.clone()].to_vec(), secret: full[r].to_vec() }
        }).collect();
        let last = firsts.last().unwrap() * RATE;
        let ranges = [payee, id].map(|s| (at(s).last().unwrap() - last, s.len()));
        let commitment = hash(&[&salt[..], payee].concat());
        let nullifier = hash(&[&fit::<PAYEE>(payee)[..], &fit::<ID>(id)[..]].concat());
        Claim { masked, segments, ranges, salt, commitment, nullifier }
    }

    /// What the contract rebuilds on its own, in this order.
    pub fn public(&self) -> Vec<Fr> {
        let lanes = |s: &[u64; 25]| pack(&s.iter().flat_map(|l| l.to_le_bytes()).collect::<Vec<_>>());
        let mut v = vec![];
        for s in &self.segments { v.extend([lanes(&s.before), lanes(&s.after), pack(&s.shown)].concat()); }
        v.extend(self.ranges.iter().flat_map(|r| [Fr::from(r.0 as u64), Fr::from(r.1 as u64)]));
        v.extend([pack(&self.commitment), pack(&self.nullifier)].concat());
        v
    }
}

/// 31 bytes to a field element, little-endian.
pub fn pack(b: &[u8]) -> Vec<Fr> { b.chunks(31).map(Fr::from_le_bytes_mod_order).collect() }

type F = FpVar<Fr>;
fn fp(bits: &[Bit]) -> Result<F, SynthesisError> { Boolean::le_bits_to_fp(bits) }
fn bits(cs: &ConstraintSystemRef<Fr>, v: u64, n: usize) -> Result<Vec<Bit>, SynthesisError> {
    (0..n).map(|i| Boolean::new_witness(cs.clone(), || Ok(v >> i & 1 == 1))).collect()
}
fn bytes(cs: &ConstraintSystemRef<Fr>, b: &[u8]) -> Result<Vec<Vec<Bit>>, SynthesisError> { b.iter().map(|b| bits(cs, *b as u64, 8)).collect() }
/// Ties field elements (bytes, or anything below 256) to the next public inputs.
fn expose(cs: &ConstraintSystemRef<Fr>, b: &[F]) -> Result<(), SynthesisError> {
    for c in b.chunks(31) {
        let mut sum = F::zero();
        for (i, x) in c.iter().enumerate() { sum += x * Fr::from(256u64).pow([i as u64]); }
        F::new_input(cs.clone(), || sum.value())?.enforce_equal(&sum)?;
    }
    Ok(())
}
fn state_bytes(a: &Lanes) -> Result<Vec<F>, SynthesisError> { a.iter().flat_map(|l| l.chunks(8)).map(fp).collect() }
fn val(x: &F) -> u64 { x.value().map_or(0, |v| v.into_bigint().as_ref()[0]) }

/// `len` bytes of `from` at `offset`, then zeros, as `N` values; and the flags that say which are inside.
fn window(cs: &ConstraintSystemRef<Fr>, from: &[F], (offset, len): (usize, usize), n: usize) -> Result<(Vec<F>, Vec<Bit>), SynthesisError> {
    let o = bits(cs, offset as u64, 9)?;
    F::new_input(cs.clone(), || Ok(Fr::from(offset as u64)))?.enforce_equal(&fp(&o)?)?;
    let mut a = from.to_vec();
    for (k, b) in o.iter().enumerate().rev() {
        let d = 1usize << k;
        a = (0..a.len()).map(|i| { let far = a.get(i + d).cloned().unwrap_or(F::zero()); b.select(&far, &a[i]) }).collect::<Result<_, _>>()?;
    }
    let inside: Vec<Bit> = (0..n).map(|i| Boolean::new_witness(cs.clone(), || Ok(i < len))).collect::<Result<_, _>>()?;
    let mut sum = F::zero();
    for (i, f) in inside.iter().enumerate() {
        sum += F::from(f.clone());
        if i > 0 { (F::one() - F::from(inside[i - 1].clone())).mul_equals(&F::from(f.clone()), &F::zero())?; }
    }
    F::new_input(cs.clone(), || Ok(Fr::from(len as u64)))?.enforce_equal(&sum)?;
    Ok((a[..n].iter().zip(&inside).map(|(x, f)| x * F::from(f.clone())).collect(), inside))
}
/// Splits values into 8 bits each; where `inside`, refuses what would end or escape a JSON string.
fn text(cs: &ConstraintSystemRef<Fr>, w: &[F], inside: &[Bit]) -> Result<Vec<Vec<Bit>>, SynthesisError> {
    w.iter().enumerate().map(|(i, x)| {
        let b = bits(cs, val(x), 8)?;
        fp(&b)?.enforce_equal(x)?;
        if let Some(f) = inside.get(i) {
            let f = F::from(f.clone());
            (F::one() - F::from(Boolean::kary_or(&b[5..8])?)).mul_equals(&f, &F::zero())?;
            let bad = (x - Fr::from(b'"')) * (x - Fr::from(b'\\'));
            let inverse = F::new_witness(cs.clone(), || Ok(bad.value()?.inverse().unwrap_or(Fr::zero())))?;
            (F::one() - &bad * inverse).mul_equals(&f, &F::zero())?;
        }
        Ok(b)
    }).collect()
}

impl ConstraintSynthesizer<Fr> for Claim {
    fn generate_constraints(self, cs: ConstraintSystemRef<Fr>) -> Result<(), SynthesisError> {
        let mut secret = vec![];
        for s in &self.segments {
            let mut a: Lanes = s.before.iter().map(|l| bits(&cs, *l, 64)).collect::<Result<_, _>>()?;
            expose(&cs, &state_bytes(&a)?)?;
            let b = bytes(&cs, &s.secret)?;
            b.chunks(RATE).for_each(|c| absorb_gadget(&mut a, c));
            expose(&cs, &state_bytes(&a)?)?;
            secret = b.iter().map(|b| fp(b)).collect::<Result<_, _>>()?;
            let shown: Vec<F> = s.shown.iter().map(|x| F::new_witness(cs.clone(), || Ok(Fr::from(*x)))).collect::<Result<_, _>>()?;
            for (p, x) in shown.iter().zip(&secret) { (p - Fr::from(HIDDEN)).mul_equals(&(p - x), &F::zero())?; }
            expose(&cs, &shown)?;
        }
        let (payee, in_payee) = window(&cs, &secret, self.ranges[0], PAYEE)?;
        let (id, in_id) = window(&cs, &secret, self.ranges[1], ID)?;
        let (payee_bits, id_bits) = (text(&cs, &payee, &in_payee)?, text(&cs, &id, &in_id)?);
        let digest = |blocks: Vec<Vec<Bit>>| -> Result<(), SynthesisError> {
            let mut a = zero_state();
            absorb_gadget(&mut a, &blocks);
            expose(&cs, &state_bytes(&a[..4].to_vec())?)
        };
        // salt | payee | 1 0… 0x80: the padding's first bit follows the payee, wherever it ends
        let mut m = bytes(&cs, &self.salt)?;
        for i in 0..=PAYEE {
            let end = match i { 0 => !&in_payee[0], PAYEE => in_payee[i - 1].clone(), _ => &in_payee[i - 1] & &!&in_payee[i] };
            let mut b = payee_bits.get(i).cloned().unwrap_or(vec![Boolean::FALSE; 8]);
            b[0] = &b[0] | &end;
            m.push(b);
        }
        m.extend(UInt8::<Fr>::constant_vec(&[0, 0x80][..RATE - m.len()]).iter().map(|b| b.to_bits_le().unwrap()));
        digest(m)?;
        let mut m = [payee_bits, id_bits].concat();
        m.extend(UInt8::<Fr>::constant_vec(&[1, 0, 0x80]).iter().map(|b| b.to_bits_le().unwrap()));
        digest(m)
    }
}

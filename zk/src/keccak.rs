//! Keccak-f[1600], natively and as constraints. Lanes are 64 bits, least significant first.
use ark_bls12_381::Fr;
use ark_r1cs_std::prelude::*;
use ark_relations::r1cs::SynthesisError;

pub const RATE: usize = 136;
pub type Bit = Boolean<Fr>;
pub type Lanes = Vec<Vec<Bit>>;

pub const RC: [u64; 24] = {
    let (mut out, mut r, mut i) = ([0u64; 24], 1u8, 0);
    while i < 24 {
        let mut j = 0;
        while j < 7 {
            if r & 1 == 1 { out[i] |= 1 << ((1u32 << j) - 1); }
            r = (r << 1) ^ if r >> 7 == 1 { 0x71 } else { 0 };
            j += 1;
        }
        i += 1;
    }
    out
};
/// (from lane, rotation) of each lane after rho and pi.
fn rho_pi() -> [(usize, usize); 25] {
    let mut t = [(0, 0); 25];
    let (mut x, mut y) = (1, 0);
    for n in 0..24 {
        let (nx, ny) = (y, (2 * x + 3 * y) % 5);
        t[nx + 5 * ny] = (x + 5 * y, (n + 1) * (n + 2) / 2 % 64);
        (x, y) = (nx, ny);
    }
    t
}

pub fn permute(a: &mut [u64; 25]) {
    let t = rho_pi();
    for rc in RC {
        let c: [u64; 5] = std::array::from_fn(|x| (0..5).fold(0, |s, y| s ^ a[x + 5 * y]));
        for i in 0..25 { a[i] ^= c[(i + 4) % 5] ^ c[(i + 1) % 5].rotate_left(1); }
        let b: [u64; 25] = std::array::from_fn(|i| a[t[i].0].rotate_left(t[i].1 as u32));
        for i in 0..25 { let y = i / 5 * 5; a[i] = b[i] ^ (!b[y + (i + 1) % 5] & b[y + (i + 2) % 5]); }
        a[0] ^= rc;
    }
}
pub fn absorb(a: &mut [u64; 25], block: &[u8]) {
    for (i, w) in block.chunks(8).enumerate() { a[i] ^= u64::from_le_bytes(w.try_into().unwrap()); }
    permute(a);
}
pub fn pad(m: &[u8]) -> Vec<u8> {
    let mut v = m.to_vec();
    v.push(1);
    v.resize(v.len().div_ceil(RATE) * RATE, 0);
    *v.last_mut().unwrap() |= 0x80;
    v
}

fn xor(a: &[Bit], b: &[Bit]) -> Vec<Bit> { a.iter().zip(b).map(|(a, b)| a ^ b).collect() }
fn rotl(a: &[Bit], n: usize) -> Vec<Bit> { (0..64).map(|i| a[(i + 64 - n) % 64].clone()).collect() }

pub fn permute_gadget(a: &mut Lanes) {
    let t = rho_pi();
    for rc in RC {
        let c: Lanes = (0..5).map(|x| (1..5).fold(a[x].clone(), |s, y| xor(&s, &a[x + 5 * y]))).collect();
        let d: Lanes = (0..5).map(|x| xor(&c[(x + 4) % 5], &rotl(&c[(x + 1) % 5], 1))).collect();
        for i in 0..25 { a[i] = xor(&a[i], &d[i % 5]); }
        let b: Lanes = (0..25).map(|i| rotl(&a[t[i].0], t[i].1)).collect();
        for i in 0..25 {
            let (y, n) = (i / 5 * 5, i % 5);
            a[i] = (0..64).map(|z| &b[i][z] ^ &(&!&b[y + (n + 1) % 5][z] & &b[y + (n + 2) % 5][z])).collect();
        }
        for z in 0..64 { if rc >> z & 1 == 1 { a[0][z] = !&a[0][z]; } }
    }
}
/// `block`: 136 bytes, each as 8 bits, least significant first.
pub fn absorb_gadget(a: &mut Lanes, block: &[Vec<Bit>]) {
    for (i, w) in block.chunks(8).enumerate() { a[i] = xor(&a[i], &w.concat()); }
    permute_gadget(a);
}
pub fn zero_state() -> Lanes { vec![vec![Boolean::FALSE; 64]; 25] }
pub fn value(a: &Lanes) -> Result<Vec<u64>, SynthesisError> {
    a.iter().map(|l| l.iter().enumerate().try_fold(0u64, |s, (i, b)| Ok(s | (b.value()? as u64) << i))).collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use sha3::{Digest, Keccak256};
    #[test]
    fn matches_sha3() {
        for n in [0, 1, 135, 136, 137, 700] {
            let m: Vec<u8> = (0..n).map(|i| (i * 7 + 3) as u8).collect();
            let mut a = [0u64; 25];
            pad(&m).chunks(RATE).for_each(|b| absorb(&mut a, b));
            let d: Vec<u8> = a[..4].iter().flat_map(|l| l.to_le_bytes()).collect();
            assert_eq!(d, Keccak256::digest(&m).to_vec());
        }
    }
}

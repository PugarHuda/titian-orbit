//! Keccak-f[1600], one block at a time: the host hashes whole messages only. The same code as ../../src/keccak.rs.
pub const RATE: usize = 136;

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
        let c: [u64; 5] = core::array::from_fn(|x| (0..5).fold(0, |s, y| s ^ a[x + 5 * y]));
        for i in 0..25 { a[i] ^= c[(i + 4) % 5] ^ c[(i + 1) % 5].rotate_left(1); }
        let b: [u64; 25] = core::array::from_fn(|i| a[t[i].0].rotate_left(t[i].1 as u32));
        for i in 0..25 { let y = i / 5 * 5; a[i] = b[i] ^ (!b[y + (i + 1) % 5] & b[y + (i + 2) % 5]); }
        a[0] ^= rc;
    }
}
pub fn absorb(a: &mut [u64; 25], block: &[u8]) {
    for (i, w) in block.chunks(8).enumerate() { a[i] ^= u64::from_le_bytes(w.try_into().unwrap()); }
    permute(a);
}

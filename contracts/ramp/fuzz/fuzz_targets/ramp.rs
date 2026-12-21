//! libFuzzer plays the escrow's random-action harness (contracts/ramp/src/harness.rs):
//! `cargo +nightly fuzz run ramp` from contracts/ramp. Every invariant is an assert there.
#![no_main]
use libfuzzer_sys::fuzz_target;

fuzz_target!(|data: &[u8]| {
    titian_ramp::harness::run(data);
});

//! Random actions over the contract's surface, oracle mocks included, with the escrow's invariants
//! checked after every step. `cargo test` plays it from seeded bytes (test.rs); `fuzz/` plays it
//! from libFuzzer. Also holds the mock oracles and the Reclaim claim signer the tests share.
extern crate std;
use std::format;
use std::string::String as StdString;
use std::vec::Vec as StdVec;

use crate::oracle::{Asset, PriceData, RedStonePrice, USD_SCALE};
use crate::*;
use arbitrary::{Arbitrary, Unstructured};
use k256::ecdsa::SigningKey;
use sha3::{Digest, Keccak256};
use soroban_sdk::testutils::{Address as _, EnvTestConfig, Ledger, MuxedAddress as _};
use soroban_sdk::{contract, contractimpl, token::StellarAssetClient, U256};

// ---- mock oracles ----

/// Reflector-shaped (SEP-40, 14 decimals): one record per asset, set by the test.
#[contract]
pub struct MockReflector;

#[contractimpl]
impl MockReflector {
    pub fn set(env: Env, asset: Symbol, price: i128, timestamp: u64) {
        env.storage().instance().set(&asset, &PriceData { price, timestamp });
    }
    pub fn unset(env: Env, asset: Symbol) {
        env.storage().instance().remove(&asset);
    }
    pub fn lastprice(env: Env, asset: Asset) -> Option<PriceData> {
        match asset {
            Asset::Other(s) => env.storage().instance().get(&s),
            Asset::Stellar(_) => None,
        }
    }
    pub fn prices(env: Env, asset: Asset, _records: u32) -> Option<Vec<PriceData>> {
        Self::lastprice(env.clone(), asset).map(|p| Vec::from_array(&env, [p]))
    }
    pub fn decimals(_env: Env) -> u32 {
        14
    }
}

/// RedStone-shaped (multi-feed adapter): 8 decimals, millisecond timestamps, and a missing feed
/// fails, as the real one does (`Storage, MissingValue`).
#[contract]
pub struct MockRedStone;

#[contractimpl]
impl MockRedStone {
    pub fn set(env: Env, feed: String, price: u128, timestamp: u64) {
        let p = RedStonePrice { package_timestamp: timestamp * 1000, price: U256::from_u128(&env, price), write_timestamp: timestamp * 1000 + 20_000 };
        env.storage().instance().set(&feed, &p);
    }
    pub fn unset(env: Env, feed: String) {
        env.storage().instance().remove(&feed);
    }
    pub fn read_price_data_for_feed(env: Env, feed_id: String) -> RedStonePrice {
        env.storage().instance().get(&feed_id).unwrap()
    }
}

// ---- Reclaim claims, signed like an attestor ----

pub const PROVIDER: &str = "http";
pub const PARAMS: &str = r#"{"method":"GET","url":"https://wise.com/gateway/v3/profiles/1/transfers/99"}"#;
pub const PHASH: &str = "0xabc123";
pub const OWNER: &str = "0xAbCdEf0000000000000000000000000000000001";

pub fn keccak(b: &[u8]) -> [u8; 32] {
    Keccak256::digest(b).into()
}

pub fn eth_addr(sk: &SigningKey) -> [u8; 20] {
    let pk = sk.verifying_key().to_encoded_point(false);
    let h = keccak(&pk.as_bytes()[1..]);
    let mut a = [0u8; 20];
    a.copy_from_slice(&h[12..]);
    a
}

pub fn hex(b: &[u8]) -> StdString {
    b.iter().map(|x| format!("{x:02x}")).collect()
}

pub fn context(intent: u64, amount: &str, recipient: &str, currency: &str, pid: &str, ts: u64) -> StdString {
    // canonical JSON: sorted keys, no whitespace
    format!(
        r#"{{"contextAddress":"0x0","contextMessage":"{intent}","extractedParameters":{{"paymentId":"{pid}","targetAmount":"{amount}","targetCurrency":"{currency}","targetRecipientId":"{recipient}","timestamp":"{ts}"}},"providerHash":"{PHASH}"}}"#
    )
}

/// Signs exactly like a Reclaim attestor (ethers `signMessage` over createSignDataForClaim).
pub fn sign(env: &Env, sk: &SigningKey, ctx: &str, ts: u32) -> Proof {
    sign_by(env, &[sk], ctx, ts)
}

pub fn sign_by(env: &Env, sks: &[&SigningKey], ctx: &str, ts: u32) -> Proof {
    let id = keccak(format!("{PROVIDER}\n{PARAMS}\n{ctx}").as_bytes());
    let msg = format!("0x{}\n{}\n{}\n{}", hex(&id), OWNER.to_lowercase(), ts, 1);
    let digest = keccak(format!("\x19Ethereum Signed Message:\n{}{}", msg.len(), msg).as_bytes());
    let mut signatures = Vec::new(env);
    for sk in sks {
        let (sig, rec) = sk.sign_prehash_recoverable(&digest).unwrap();
        let mut s = [0u8; 65];
        s[..64].copy_from_slice(&sig.to_bytes());
        s[64] = 27 + rec.to_byte();
        signatures.push_back(BytesN::from_array(env, &s));
    }
    Proof {
        provider: Bytes::from_slice(env, PROVIDER.as_bytes()),
        parameters: Bytes::from_slice(env, PARAMS.as_bytes()),
        context: Bytes::from_slice(env, ctx.as_bytes()),
        owner: Bytes::from_slice(env, OWNER.as_bytes()),
        timestamp_s: ts,
        epoch: 1,
        signatures,
    }
}

pub fn spec(env: &Env, attestors: &[&SigningKey], threshold: u32) -> ProviderSpec {
    let mut a = Vec::new(env);
    for sk in attestors {
        a.push_back(BytesN::from_array(env, &eth_addr(sk)));
    }
    ProviderSpec {
        provider_hash: Bytes::from_slice(env, PHASH.as_bytes()),
        attestors: a,
        amount_key: Bytes::from_slice(env, b"targetAmount"),
        recipient_key: Bytes::from_slice(env, b"targetRecipientId"),
        payment_id_key: Bytes::from_slice(env, b"paymentId"),
        currency_key: Bytes::from_slice(env, b"targetCurrency"),
        time_key: Bytes::from_slice(env, b"timestamp"),
        fiat_decimals: 2,
        threshold,
    }
}

pub fn payee_hash(env: &Env, payee: &str) -> BytesN<32> {
    BytesN::from_array(env, &keccak(payee.as_bytes()))
}

// ---- the harness ----

/// Reference prices the oracle mocks start at, 14 decimals: EUR (and EURC) 1.08, GBP 1.25, USDC 1.00.
const EUR: i128 = 108_000_000_000_000;
const GBP: i128 = 125_000_000_000_000;
/// The guards the harness sets: USDC within 1% of 1.00 on both sources, EUR's two pipelines
/// within 2%, every source at most a day old.
const PEG_BPS: i128 = 100;
const EUR_BPS: i128 = 200;
const MAX_AGE: u64 = 86_400;
const MAX_STEPS: usize = 200;

#[derive(Arbitrary, Debug)]
pub enum Action {
    Offer { amount: u8, premium: Option<i8> },
    Signal { buyer: u8, offer: u8, amount: u8, onward: bool },
    /// `short`: the payment is this many 256ths below what is due, and settles in part.
    Fulfill { intent: u8, short: u8 },
    /// The seller proves the payment behind a settled order was reversed; or the buyer repays it.
    Reverse { order: u8 },
    Repay { order: u8 },
    Release { intent: u8 },
    Dispute { intent: u8 },
    Vote { intent: u8, juror: u8, to_buyer: bool },
    Cancel { intent: u8 },
    Wait { secs: u16 },
    Withdraw { offer: u8, amount: u8 },
    CloseOffer { offer: u8 },
    Jury { juror: u8 },
    /// The buyer has the USDC paid to a muxed contract address with this id.
    Payout { intent: u8, id: u64 },
    /// Moves one source (FX EUR, RedStone USDC, CEX USDC, CEX EURC) off its reference, dated `age` * 2 s ago.
    Price { source: u8, off_bps: i16, age: u16 },
    /// One source stops answering.
    Drop { source: u8 },
    /// Every source fresh and on its reference again.
    Refresh,
    /// The admin removes the guards, or sets them back.
    Guards { on: bool },
    /// The admin caps the rail's hour, or lifts the cap, and may make one offer its canary.
    Rail { cap: u8, canary: Option<u8> },
    /// The admin reopens a rail its canary stopped.
    Resume,
    /// The seller lets someone move one offer's premium, no lower than `floor`, and they try `premium`.
    Manage { offer: u8, floor: i8, premium: i8 },
}

pub struct World {
    pub env: Env,
    pub ramp: RampClient<'static>,
    pub usdc: token::Client<'static>,
    fx: MockReflectorClient<'static>,
    cex: MockReflectorClient<'static>,
    rs: MockRedStoneClient<'static>,
    sk: SigningKey,
    seller: Address,
    buyers: StdVec<Address>,
    jurors: StdVec<Address>,
    /// A contract (an exchange's deposit contract, say) whose muxed address buyers pay out to.
    pub vault: Address,
    holders: StdVec<Address>,
    minted: i128,
    open: StdVec<u64>,
    pid: u32,
    guards_on: bool,
    /// Reservations refused for an oracle reason (OracleQuorum, OracleDiverged, Depegged).
    pub oracle_refusals: u32,
    /// Settlements paid to the muxed destination.
    pub muxed_payouts: u32,
    /// Orders settled in part, and payments proven reversed.
    pub partials: u32,
    pub reversals: u32,
    /// Orders the hourly cap or a stopped rail refused, and rails a canary stopped.
    pub rail_refusals: u32,
    pub halts: u32,
    /// Reservations of the clock hour while a cap was set, as the contract counts them.
    hour: (u64, i128),
}

impl World {
    pub fn new() -> World {
        // no snapshot file per run
        let env = Env::new_with_config(EnvTestConfig { capture_snapshot_at_drop: false });
        env.mock_all_auths();
        env.ledger().set_timestamp(1_800_000_000);
        let admin = Address::generate(&env);
        let seller = Address::generate(&env);
        let sac = env.register_stellar_asset_contract_v2(admin.clone());
        let fx = MockReflectorClient::new(&env, &env.register(MockReflector, ()));
        let cex = MockReflectorClient::new(&env, &env.register(MockReflector, ()));
        let rs = MockRedStoneClient::new(&env, &env.register(MockRedStone, ()));
        let id = env.register(Ramp, (admin.clone(), sac.address(), fx.address.clone(), 300u32, 3600u64, beacon_key(&env)));
        let ramp = RampClient::new(&env, &id);
        let sk = SigningKey::from_slice(&[7u8; 32]).unwrap();
        ramp.set_provider(&Symbol::new(&env, "wise"), &spec(&env, &[&sk], 1));
        ramp.set_reversal(&Symbol::new(&env, "wise"), &spec(&env, &[&sk], 1));
        let buyers: StdVec<Address> = (0..6).map(|_| Address::generate(&env)).collect();
        let jurors: StdVec<Address> = (0..4).map(|_| Address::generate(&env)).collect();
        let vault = Address::generate(&env);
        let mint = StellarAssetClient::new(&env, &sac.address());
        mint.mint(&seller, &(100_000 * USDC_UNIT));
        for j in &jurors {
            mint.mint(j, &(1_000 * USDC_UNIT));
        }
        let mut holders = StdVec::from([admin, seller.clone(), vault.clone()]);
        holders.extend(buyers.iter().cloned());
        holders.extend(jurors.iter().cloned());
        let usdc = token::Client::new(&env, &sac.address());
        let mut w = World {
            env, ramp, usdc, fx, cex, rs, sk, seller, buyers, jurors, vault, holders,
            minted: 104_000 * USDC_UNIT, open: StdVec::new(), pid: 0, guards_on: false, oracle_refusals: 0, muxed_payouts: 0, partials: 0, reversals: 0, rail_refusals: 0, halts: 0, hour: (0, 0),
        };
        w.refresh();
        w.set_guards(true);
        // one deep offer from the start, so early reservations have something to take
        w.offer_of(1_000 * USDC_UNIT, None);
        w
    }

    fn now(&self) -> u64 {
        self.env.ledger().timestamp()
    }

    fn sym(&self, s: &str) -> Symbol {
        Symbol::new(&self.env, s)
    }

    fn refresh(&self) {
        let now = self.now();
        self.fx.set(&self.sym("EUR"), &EUR, &now);
        self.fx.set(&self.sym("GBP"), &GBP, &now);
        self.cex.set(&self.sym("USDC"), &USD_SCALE, &now);
        self.cex.set(&self.sym("EURC"), &EUR, &now);
        self.rs.set(&String::from_str(&self.env, "USDC"), &100_000_000, &now);
    }

    fn set_guards(&mut self, on: bool) {
        let e = &self.env;
        let (peg, eur) = if on {
            let s = Vec::from_array(e, [Source::RedStone(self.rs.address.clone(), String::from_str(e, "USDC")), Source::Reflector(self.cex.address.clone(), self.sym("USDC"))]);
            let peg = Guard { sources: s, quorum: 2, max_age: MAX_AGE, max_div_bps: PEG_BPS as u32 };
            let s = Vec::from_array(e, [Source::Reflector(self.cex.address.clone(), self.sym("EURC"))]);
            (Some(peg), Some(Guard { sources: s, quorum: 2, max_age: MAX_AGE, max_div_bps: EUR_BPS as u32 }))
        } else {
            (None, None)
        };
        self.ramp.set_guard(&self.sym("USDC"), &peg);
        self.ramp.set_guard(&self.sym("EUR"), &eur);
        self.guards_on = on;
    }

    /// The model of the EUR price check, from the mocks' state: the primary feed at most three
    /// days old and, with the guards on, both USDC sources fresh and near 1.00 and EURC fresh
    /// and near EUR.
    fn eur_priced(&self) -> bool {
        let now = self.now();
        let fresh = |p: Option<PriceData>, age: u64| p.filter(|p| now <= p.timestamp + age).map(|p| p.price);
        let near = |p: Option<i128>, r: i128, bps: i128| p.is_some_and(|p| (p - r).abs() * 10_000 <= r * bps);
        let eur = fresh(self.fx.lastprice(&Asset::Other(self.sym("EUR"))), 3 * 86_400);
        let Some(eur) = eur else { return false };
        if !self.guards_on {
            return true;
        }
        let rs = self.rs.try_read_price_data_for_feed(&String::from_str(&self.env, "USDC")).ok().and_then(|r| r.ok());
        let rs = rs.filter(|p| now <= p.package_timestamp / 1000 + MAX_AGE).map(|p| p.price.to_u128().unwrap() as i128 * 1_000_000);
        near(rs, USD_SCALE, PEG_BPS)
            && near(fresh(self.cex.lastprice(&Asset::Other(self.sym("USDC"))), MAX_AGE), USD_SCALE, PEG_BPS)
            && near(fresh(self.cex.lastprice(&Asset::Other(self.sym("EURC"))), MAX_AGE), eur, EUR_BPS)
    }

    fn intent(&self, k: u8) -> Option<u64> {
        (!self.open.is_empty()).then(|| self.open[k as usize % self.open.len()])
    }

    fn offer(&self, k: u8) -> Option<u64> {
        let n = self.ramp.offer_count();
        (n > 0).then(|| k as u64 % n)
    }

    fn offer_of(&self, amount: i128, premium_bps: Option<i32>) {
        let (r, e) = (&self.ramp, &self.env);
        let terms = Terms { min_order: 0, max_order: 0, gate: None, premium_bps };
        let _ = r.try_create_offer(&self.seller, &amount, &self.sym("EUR"), &9_300_000, &self.sym("wise"), &payee_hash(e, "seller-wise-42"), &Bytes::from_slice(e, b"s"), &terms);
    }

    pub fn step(&mut self, a: &Action) {
        let (r, e) = (&self.ramp, &self.env);
        match *a {
            Action::Offer { amount, premium } => {
                self.offer_of((10 + amount as i128 % 50) * USDC_UNIT, premium.map(|p| p as i32));
            }
            Action::Signal { buyer, offer, amount, onward } => {
                let Some(o) = self.offer(offer) else { return };
                let b = &self.buyers[buyer as usize % self.buyers.len()];
                let a = (1 + amount as i128 % 20) * USDC_UNIT;
                let onward = onward.then(|| Onward { currency: self.sym("GBP"), provider: self.sym("wise"), payee_hash: payee_hash(e, "g"), payee_box: Bytes::from_slice(e, b"s") });
                let eur = r.offer(&o).currency == self.sym("EUR");
                let (halted, cap) = (r.rail_halted(&self.sym("wise")), r.rail_guard(&self.sym("wise")).map_or(0, |g| g.hourly_cap));
                match r.try_signal_intent(b, b, &o, &a, &None, &onward) {
                    Ok(Ok(i)) => {
                        assert!(!halted, "an order was reserved on a stopped rail");
                        if cap > 0 {
                            let h = self.now() / 3600;
                            self.hour = (h, if self.hour.0 == h { self.hour.1 } else { 0 } + a);
                            assert!(self.hour.1 <= cap, "more was reserved in an hour than the rail's cap");
                        }
                        assert_eq!(r.buyer_stats(b).lost, 0, "a buyer with an unrepaid reversal reserved");
                        // the invariant the guard exists for: no order is priced off a stale,
                        // divergent or depegged oracle
                        assert!(!eur || self.eur_priced(), "an EUR order was reserved while the oracle check should refuse it");
                        self.open.push(i);
                    }
                    Err(Ok(err)) if [Error::OracleQuorum, Error::OracleDiverged, Error::Depegged].iter().any(|x| err.get_code() == *x as u32) => {
                        self.oracle_refusals += 1;
                    }
                    Err(Ok(err)) if [Error::RailHalted, Error::RailCap].iter().any(|x| err.get_code() == *x as u32) => {
                        assert!(halted || cap > 0, "a rail with no cap refused an order");
                        self.rail_refusals += 1;
                    }
                    _ => {}
                }
            }
            Action::Fulfill { intent, short } => {
                let Some(i) = self.intent(intent) else { return };
                let Ok(Ok(it)) = r.try_intent(&i) else { return };
                if r.offer(&it.offer_id).currency != self.sym("EUR") {
                    return;
                }
                self.pid += 1;
                let it_rail = self.sym("wise");
                // three in four pay in full
                let short = if short % 4 == 0 { short as i128 } else { 0 };
                let paid = it.fiat_due - it.fiat_due * short / 256;
                let due = format!("{}.{:02}", paid / 100, paid % 100);
                let ctx = context(i, &due, "seller-wise-42", "EUR", &format!("p{}", self.pid), it.created * 1000);
                let muxed = r.payout(&i).is_some() && it.onward.is_empty();
                let before = self.usdc.balance(&self.vault);
                let p = sign(e, &self.sk, &ctx, it.created as u32);
                let ok = if paid < it.fiat_due {
                    assert!(r.try_fulfill(&i, &p).is_err(), "an underpaid order was released in full");
                    r.try_fulfill_partial(&i, &p).is_ok()
                } else {
                    r.try_fulfill(&i, &p).is_ok()
                };
                if ok && r.rail_guard(&it_rail).is_some_and(|g| g.canary == Some(it.offer_id)) {
                    assert!(r.rail_halted(&it_rail), "the canary offer was taken and the rail stayed open");
                    self.halts += 1;
                }
                self.partials += (ok && paid < it.fiat_due) as u32;
                if ok && muxed {
                    // a muxed payout lands on the destination's base address, less the fee
                    let part = it.amount * paid / it.fiat_due;
                    assert_eq!(self.usdc.balance(&self.vault) - before, part - it.fee * part / it.amount);
                    self.muxed_payouts += 1;
                }
            }
            Action::Reverse { order } => {
                let i = order as u64 % r.intent_count().max(1);
                let Some(rc) = r.receipt(&i) else { return };
                let mut pid = [0u8; 16];
                let n = rc.payment_id.len() as usize;
                rc.payment_id.copy_into_slice(&mut pid[..n]);
                let ctx = context(i, "0", "seller-wise-42", "EUR", std::str::from_utf8(&pid[..n]).unwrap(), 0).replace(r#""contextMessage":""#, r#""contextMessage":"reversal:"#);
                self.reversals += r.try_prove_reversal(&i, &sign(e, &self.sk, &ctx, self.now() as u32)).is_ok() as u32;
            }
            Action::Repay { order } => {
                let i = order as u64 % r.intent_count().max(1);
                if let Some(rc) = r.reversal(&i) {
                    let _ = r.try_repay_reversal(&rc.buyer, &i);
                }
            }
            Action::Release { intent } => {
                if let Some(i) = self.intent(intent) {
                    let _ = r.try_seller_release(&i);
                }
            }
            Action::Dispute { intent } => {
                let Some(i) = self.intent(intent) else { return };
                if let Ok(Ok(it)) = r.try_intent(&i) {
                    let _ = r.try_dispute(&it.recipient, &i);
                }
            }
            Action::Vote { intent, juror, to_buyer } => {
                let Some(i) = self.intent(intent) else { return };
                seat(e, r, i);
                let panel = r.panel(&i);
                if panel.is_empty() {
                    return;
                }
                let m = panel.get(juror as u32 % panel.len()).unwrap();
                // commit, or reveal if already committed (a wrong guess at the vote is refused)
                let salt = BytesN::from_array(e, &[if to_buyer { 1 } else { 2 }; 32]);
                let cm = r.vote_commitment(&m, &i, &to_buyer, &salt);
                if r.try_commit_vote(&m, &i, &cm).is_err() {
                    let _ = r.try_reveal_vote(&m, &i, &to_buyer, &salt);
                }
            }
            Action::Cancel { intent } => {
                if let Some(i) = self.intent(intent) {
                    let _ = r.try_cancel_intent(&i);
                }
            }
            // under the hour an order lives, mostly; a day's staleness takes many waits
            Action::Wait { secs } => e.ledger().set_timestamp(self.now() + secs as u64 % 5_000),
            Action::Withdraw { offer, amount } => {
                if let Some(o) = self.offer(offer) {
                    let _ = r.try_withdraw(&o, &((1 + amount as i128 % 30) * USDC_UNIT));
                }
            }
            Action::CloseOffer { offer } => {
                if let Some(o) = self.offer(offer) {
                    let _ = r.try_close_offer(&o);
                }
            }
            Action::Jury { juror } => {
                let j = &self.jurors[juror as usize % self.jurors.len()];
                if r.juror(j).is_some() {
                    let _ = r.try_leave_panel(j);
                } else {
                    let _ = r.try_join_panel(j, &(10 * USDC_UNIT));
                }
            }
            Action::Payout { intent, id } => {
                if let Some(i) = self.intent(intent) {
                    let _ = r.try_set_payout(&i, MuxedAddress::new(self.vault.clone(), id));
                }
            }
            Action::Price { source, off_bps, age } => {
                // up to 1.5% for USDC and 3% for EUR: either side of the 1% and 2% bounds
                let off = (off_bps % if source % 4 == 1 || source % 4 == 2 { 151 } else { 301 }) as i128;
                let ts = self.now().saturating_sub(age as u64 * 2);
                match source % 4 {
                    0 => self.fx.set(&self.sym("EUR"), &(EUR * (10_000 + off) / 10_000), &ts),
                    1 => self.rs.set(&String::from_str(e, "USDC"), &((100_000_000 * (10_000 + off) / 10_000) as u128), &ts),
                    2 => self.cex.set(&self.sym("USDC"), &(USD_SCALE * (10_000 + off) / 10_000), &ts),
                    _ => self.cex.set(&self.sym("EURC"), &(EUR * (10_000 + off) / 10_000), &ts),
                }
            }
            Action::Drop { source } => match source % 4 {
                0 => self.fx.unset(&self.sym("EUR")),
                1 => self.rs.unset(&String::from_str(e, "USDC")),
                2 => self.cex.unset(&self.sym("USDC")),
                _ => self.cex.unset(&self.sym("EURC")),
            },
            Action::Refresh => self.refresh(),
            Action::Guards { on } => self.set_guards(on),
            Action::Rail { cap, canary } => r.set_rail_guard(&self.sym("wise"), &(cap as i128 % 100 * USDC_UNIT), &canary.and_then(|k| self.offer(k))),
            Action::Resume => r.resume_rail(&self.sym("wise")),
            Action::Manage { offer, floor, premium } => {
                let Some(o) = self.offer(offer) else { return };
                let before = r.offer(&o);
                r.set_manager(&o, &Some(Manager { who: self.buyers[0].clone(), min_premium_bps: floor as i32 }));
                let ok = r.try_manage_premium(&o, &(premium as i32)).is_ok();
                let after = r.offer(&o);
                assert!(!ok || (premium >= floor && after.premium_bps == Some(premium as i32)), "a manager went below the seller's floor");
                assert_eq!((after.available, after.locked, after.bond, after.seller), (before.available, before.locked, before.bond, before.seller), "a manager touched more than the premium");
            }
        }
    }

    /// The contract holds exactly what its offers, jurors and insurance pool account for, no
    /// offer goes negative, and no USDC is created or lost anywhere.
    pub fn check(&mut self) {
        let r = &self.ramp;
        self.open.retain(|i| r.try_intent(i).is_ok());
        let mut held = r.insurance();
        for o in 0..r.offer_count() {
            let of = r.offer(&o);
            assert!(of.available >= 0 && of.locked >= 0 && of.bond >= 0);
            held += of.available + of.locked + of.bond;
        }
        for j in r.pool().iter() {
            held += r.juror(&j).unwrap().stake;
        }
        let mine = self.usdc.balance(&r.address);
        assert_eq!(mine, held, "the escrow backs every offer");
        let total: i128 = self.holders.iter().map(|a| self.usdc.balance(a)).sum();
        assert_eq!(total + mine, self.minted, "no USDC created or lost");
    }
}

/// Plays `data` as up to MAX_STEPS actions, checking the invariants after each, and returns the
/// world so a caller can see how far the run got.
pub fn run(data: &[u8]) -> World {
    let mut w = World::new();
    let mut u = Unstructured::new(data);
    for _ in 0..MAX_STEPS {
        if u.is_empty() {
            break;
        }
        let Ok(a) = Action::arbitrary(&mut u) else { break };
        w.step(&a);
        w.check();
    }
    w
}

// ---- a drand-shaped beacon the tests hold the key of ----

use soroban_sdk::crypto::bls12_381::{Bls12381Fr, Bls12381G1Affine, Bls12381G2Affine};

const BEACON_SK: u32 = 424_242;

fn beacon_scalar(env: &Env) -> Bls12381Fr {
    Bls12381Fr::from_u256(U256::from_u32(env, BEACON_SK))
}

/// The public key to deploy a test ramp with.
pub fn beacon_key(env: &Env) -> BytesN<192> {
    let g2 = Bls12381G2Affine::from_bytes(BytesN::from_array(env, &crate::beacon::G2));
    env.crypto().bls12_381().g2_mul(&g2, &beacon_scalar(env)).to_bytes()
}

/// The signature that beacon publishes for `round`.
pub fn beacon_sig(env: &Env, round: u64) -> BytesN<96> {
    let h: Bls12381G1Affine = crate::beacon::message(env, round);
    env.crypto().bls12_381().g1_mul(&h, &beacon_scalar(env)).to_bytes()
}

/// If this order's jurors wait for a beacon round, waits it out and draws them.
pub fn seat(env: &Env, ramp: &RampClient, intent: u64) {
    if let Some(d) = ramp.pending_draw(&intent) {
        let at = crate::beacon::published_at(d.round);
        if env.ledger().timestamp() < at {
            env.ledger().set_timestamp(at);
        }
        ramp.draw_jurors(&intent, &beacon_sig(env, d.round));
    }
}

//! Titian ramp: peer-to-peer fiat -> USDC escrow on Soroban.
//!
//! A seller locks USDC in an offer and names how they want to be paid (a payment app and
//! their recipient id there). A buyer locks part of the offer with an intent, pays the
//! seller off-chain, then proves that payment with a Reclaim zkTLS claim. The contract checks
//! the attestor signature AND the claim contents (amount, recipient, currency, payment id,
//! intent binding) and releases the USDC.
//!
//! Trust model: the admin only curates payment rails. An offer copies its rail's rules
//! (attestors, threshold, field names) when it is created, so a later admin change can never
//! release that seller's USDC. If a proof cannot be produced, the seller can release by hand,
//! and either party can raise a dispute that a k-of-n arbiter panel settles, and only to the
//! buyer or back to the seller. Sellers post a bond; losing a dispute costs them part of it.
#![no_std]

mod beacon;
mod oracle;
mod proof;
mod tw;
#[cfg(test)]
mod test;
/// Random-action harness shared by `cargo test` and the cargo-fuzz target in `fuzz/`.
#[cfg(any(test, feature = "testutils"))]
pub mod harness;

pub use oracle::{Guard, Source};
use oracle::{Asset, ReflectorClient, USD_SCALE};
use tw::{TwClient, TwMultiClient};
use soroban_sdk::{
    contract, contracterror, contractevent, contractimpl, contracttype, panic_with_error, symbol_short, token,
    xdr::ToXdr, Address, Bytes, BytesN, Env, IntoVal, Map, MuxedAddress, String, Symbol, Val, Vec,
};

/// Fixed-point scale for prices: fiat units per 1 USDC, times 10^7.
pub const PRICE_SCALE: i128 = 10_000_000;
/// USDC on Stellar has 7 decimals.
const USDC_UNIT: i128 = 10_000_000;
const DAY_LEDGERS: u32 = 17_280;
/// Records are kept for a week, the network's own minimum, and a write extends one that has less than a day left. Asking
/// for 120 days cost 17 times as much once testnet's rent rose. Nothing is lost after that: a persistent entry is archived,
/// not deleted, and the next call that names it restores it, so a spent payment id can never look unspent.
const TTL_LOW: u32 = DAY_LEDGERS;
const TTL_BUMP: u32 = 7 * DAY_LEDGERS;

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq, PartialOrd, Ord)]
#[repr(u32)]
pub enum Error {
    NotFound = 1,
    BadAmount = 2,
    PriceOutOfBand = 3,
    NoOraclePrice = 4,
    UnknownProvider = 5,
    InsufficientLiquidity = 6,
    IntentExpired = 7,
    IntentNotExpired = 8,
    FieldTooLarge = 9,
    ClaimIdentifierMismatch = 10,
    UnknownAttestor = 11,
    WrongProvider = 12,
    WrongIntent = 13,
    WrongRecipient = 14,
    WrongCurrency = 15,
    AmountTooLow = 16,
    PaymentBeforeIntent = 17,
    PaymentAlreadyUsed = 18,
    MissingField = 19,
    RefAlreadyUsed = 20,
    RecipientBusy = 21,
    OverLimit = 22,
    NotParty = 23,
    Disputed = 24,
    NotDisputed = 25,
    FeeTooHigh = 26,
    OrderSize = 27,
    AlreadyVoted = 28,
    NotArbiter = 29,
    OfferBusy = 30,
    Cooldown = 31,
    Paused = 32,
    StakeTooLow = 33,
    JurorBusy = 34,
    PoolFull = 35,
    EscrowExists = 36,
    EscrowPaid = 37,
    NotOptimistic = 38,
    Claimed = 39,
    /// The panel has ruled: it waits out the appeal window, or the appeal round.
    Ruled = 40,
    /// No juror left to hear an appeal.
    NoPanel = 41,
    AppealClosed = 42,
    /// Commit-reveal: the reveal phase has not opened yet (not every juror has committed and
    /// the commit window is still running).
    RevealNotOpen = 43,
    /// Commit-reveal: the reveal phase is open, so no new commitments.
    RevealOpen = 44,
    /// Commit-reveal: no commitment from this juror, or the vote and salt do not match it.
    BadReveal = 45,
    /// Mediation: no split proposed, or the proposer tried to accept its own.
    NoSplit = 46,
    /// Fewer fresh price sources than the admin's quorum: some are stale or missing.
    OracleQuorum = 47,
    /// A price source strays from the reference further than the admin's bound.
    OracleDiverged = 48,
    /// USDC is further from 1.00 USD than the peg guard allows.
    Depegged = 49,
    /// A payment this buyer was paid out for was proven reversed, and not repaid since.
    Reversed = 50,
    /// Not the beacon's signature for the round this draw waits for.
    BadBeacon = 51,
    /// The beacon still has time to deliver this draw's round.
    DrawNotOpen = 52,
    /// The rail's canary offer was taken with a proof that should not exist.
    RailHalted = 53,
    /// This order would take the rail past its hourly cap.
    RailCap = 54,
}

/// Highest protocol fee the admin can ever set: 1%.
const MAX_FEE_BPS: u32 = 100;
/// How long the arbiter has to rule after a disputed intent's expiry. After that anyone may
/// cancel it back to the seller, so a dispute cannot freeze liquidity forever.
const DISPUTE_WINDOW: u64 = 7 * 86_400;
/// Share of a disputed amount paid to the buyer from the seller's bond when the panel rules
/// for the buyer: 10%.
const SLASH_BPS: i128 = 1_000;
/// Evidence notes per intent, and bytes per note.
const MAX_EVIDENCE: u32 = 8;
const MAX_NOTE: u32 = 512;
/// Orders a buyer may let expire (or lose to the panel) in a day before a 24-hour cooldown.
const MAX_STRIKES: u32 = 3;
const STRIKE_WINDOW: u64 = 86_400;
/// A remittance's cash-out offer is refundable to the sender by anyone after this.
const REMIT_TTL: u64 = 2 * 86_400;
/// An unpaid escrow goes back to its seller after this (same as the app's refund button).
const ESCROW_REFUND_AFTER: u64 = 86_400;
/// Bounds of the window a seller gives themselves to dispute an optimistic "I paid".
const MIN_CLAIM_WINDOW: u64 = 3_600;
const MAX_CLAIM_WINDOW: u64 = 7 * 86_400;
/// Share of each protocol fee kept in the contract as an insurance pool: 20%.
const INSURANCE_BPS: i128 = 2_000;
/// Members drawn per dispute.
const PANEL_SIZE: u32 = 3;
/// Largest juror pool. A dispute reads and writes every pool juror's entry (see `draw_panel`),
/// so the pool must stay well under Soroban's per-transaction entry limits, or anyone could
/// stake enough small accounts to make every dispute fail.
const MAX_POOL: u32 = 30;
/// A new juror is drawn only after sitting in the pool this long, so nobody can join right
/// before disputing their own order and hope to judge it. Testnet value; production wants days.
const JUROR_WARMUP: u64 = 3_600;
/// Share of their stake a pool juror loses for voting against the ruling; it goes to the
/// pool jurors who voted with it.
const JUROR_SLASH_BPS: i128 = 1_000;
/// A disputed order's jurors come from the first beacon round at least this far ahead of the
/// ledger that opened it, so nobody can know the draw when they dispute.
const DRAW_DELAY: u64 = 30;
/// If the beacon has not been used this long after its round, the standing arbiters sit instead.
const DRAW_FALLBACK: u64 = 86_400;
/// Orders this large get an appeal window: a ruling executes only after APPEAL_WINDOW, and
/// the losing side may appeal once to a fresh panel (Kleros, Bisq). Smaller orders execute at once.
const APPEAL_MIN: i128 = 100 * USDC_UNIT;
const APPEAL_WINDOW: u64 = 86_400;
/// Commit-reveal: how long jurors have to commit before reveals open without the stragglers.
pub const COMMIT_WINDOW: u64 = 43_200;
/// The appellant posts 5% of the order: refunded if the appeal overturns the ruling, otherwise
/// it goes to the insurance pool.
const APPEAL_BOND_BPS: i128 = 500;
/// How long after a release its payment can be proven reversed.
const REVERSAL_WINDOW: u64 = 90 * 86_400;
/// A seller with this many sales and no lost disputes posts half the bond.
const TRUSTED_FILLS: u32 = 10;

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Config {
    pub admin: Address,
    pub usdc: Address,
    pub oracle: Address,
    /// Max distance of an offer price from the Reflector rate, in basis points.
    pub band_bps: u32,
    /// Seconds a buyer has to pay and prove before liquidity returns to the seller.
    pub intent_ttl: u64,
    /// Standing arbiters, drawn only when the staked juror pool cannot fill a panel.
    /// `arbiter_k` matching votes of the drawn panel settle a dispute, only to the buyer or
    /// back to the seller.
    pub arbiters: Vec<Address>,
    pub arbiter_k: u32,
    /// Bond a seller posts with an offer, basis points of its size. Slashed toward a buyer
    /// the panel rules for, returned when the offer closes.
    pub bond_bps: u32,
    /// Protocol fee on released USDC, basis points (capped at MAX_FEE_BPS).
    pub fee_bps: u32,
    pub fee_to: Address,
    /// A new buyer may reserve up to `base_limit`; each completed purchase adds that much
    /// again, up to `max_limit`. Bounds what one fresh account can lock without paying.
    pub base_limit: i128,
    pub max_limit: i128,
    /// USDC a seller stakes to join the juror pool. 0 = pool closed.
    pub juror_stake: i128,
}

/// Lifetime counters, for /stats beyond what the RPC keeps.
#[contracttype]
#[derive(Clone, Debug, Default, Eq, PartialEq)]
pub struct Totals {
    pub orders: u64,
    pub settled: u64,
    pub volume: i128,
    pub disputes: u64,
}

/// A staked member of the juror pool.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Juror {
    pub stake: i128,
    /// Disputes this juror sits on right now. They can leave only at 0.
    pub cases: u32,
    /// When they joined; drawn only after `JUROR_WARMUP`.
    pub since: u64,
}

/// How to read one payment app's Reclaim claim. Keys are names inside
/// `context.extractedParameters`; an empty key skips that check.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ProviderSpec {
    /// `providerHash` the claim must carry. Pins the exact zkTLS provider config, so a
    /// look-alike provider pointed at an attacker's server cannot produce valid claims.
    pub provider_hash: Bytes,
    /// Attestor addresses trusted for this rail only. Reclaim's witnesses for real payment
    /// apps; a separate key for the public demo rail, which can never sign for a real rail.
    pub attestors: Vec<BytesN<20>>,
    pub amount_key: Bytes,
    pub recipient_key: Bytes,
    pub payment_id_key: Bytes,
    pub currency_key: Bytes,
    /// Payment time key (unix seconds or millis). Empty = only claim time is checked.
    pub time_key: Bytes,
    pub fiat_decimals: u32,
    /// Distinct attestor signatures a claim needs (k of n). 0 is treated as 1.
    pub threshold: u32,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Offer {
    pub seller: Address,
    pub currency: Symbol,
    pub price_e7: i128,
    pub provider: Symbol,
    /// The rail's rules as they were when the offer was made. Pinned: the admin cannot
    /// change which attestors may release this seller's USDC.
    pub spec: ProviderSpec,
    /// keccak256 of the seller's recipient id exactly as it appears in the claim. The id
    /// itself is not on-chain in the clear.
    pub payee_hash: BytesN<32>,
    /// The recipient id sealed for the anchor, which reveals it only to a buyer with an
    /// open intent on this offer. Opaque to the contract.
    pub payee_box: Bytes,
    /// USDC free to be taken.
    pub available: i128,
    /// USDC held by open intents.
    pub locked: i128,
    /// Seller's bond, on top of `available` + `locked`.
    pub bond: i128,
    pub min_order: i128,
    /// 0 = no maximum.
    pub max_order: i128,
    /// If set, this address must co-sign every intent (an anchor that rate-limits buyers,
    /// like ZKP2P's gating service). Unset = anyone may reserve.
    pub gate: Option<Address>,
    /// Set: the price floats at the oracle rate plus this many basis points, so it never
    /// goes stale. Unset: `price_e7` is fixed.
    pub premium_bps: Option<i32>,
    /// No new orders while paused (the seller is away).
    pub paused: bool,
    /// 0, or the time after which anyone may close the offer back to its seller.
    pub expires: u64,
    /// USDC sold from this offer so far.
    pub sold: i128,
    pub closed: bool,
}

/// Seller-chosen order rules for a new offer.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Terms {
    pub min_order: i128,
    pub max_order: i128,
    pub gate: Option<Address>,
    /// Float at the oracle rate plus this premium (within the band) instead of a fixed price.
    pub premium_bps: Option<i32>,
}

/// Where a buyer's USDC goes next instead of their wallet: a cash-out offer in the
/// recipient's name at the oracle rate. EUR in, BRL out to someone else's bank: a remittance
/// through two peer-to-peer legs.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Onward {
    pub currency: Symbol,
    pub provider: Symbol,
    pub payee_hash: BytesN<32>,
    pub payee_box: Bytes,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Evidence {
    pub by: Address,
    pub note: Bytes,
    pub at: u64,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Votes {
    pub buyer: Vec<Address>,
    pub seller: Vec<Address>,
}

/// Mediation, as in Bisq: one side offers the buyer `buyer_bps` of a disputed order.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Split {
    pub by: Address,
    pub buyer_bps: u32,
}

/// A buyer's refundable deposit on one intent.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Deposit {
    pub by: Address,
    pub amount: i128,
}

/// A panel waiting for its beacon round. The jurors who may be drawn, and their weights, are fixed
/// when the dispute opens and none of them can leave until the draw.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Draw {
    pub round: u64,
    pub jurors: Vec<Address>,
    pub weights: Vec<u64>,
}

/// Who may move an offer's floating price for its seller, and the lowest premium they may set.
/// They can touch nothing else: not the USDC, the payee or the pause.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Manager {
    pub who: Address,
    pub min_premium_bps: i32,
}

/// A rail's alarm. `canary`: an offer whose payee does not exist, so no honest proof can take it.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct RailGuard {
    /// Most USDC that may be reserved per clock hour. 0 = no cap.
    pub hourly_cap: i128,
    pub canary: Option<u64>,
}

/// A panel ruling on an order of at least APPEAL_MIN, waiting out its appeal window.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Ruling {
    pub to_buyer: bool,
    pub at: u64,
    /// Who appealed (none yet), and the bond they posted.
    pub appellant: Option<Address>,
    pub appeal_bond: i128,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Intent {
    pub offer_id: u64,
    pub caller: Address,
    pub recipient: Address,
    pub amount: i128,
    /// Fiat the buyer must send, in the provider's minor units (e.g. cents).
    pub fiat_due: i128,
    pub created: u64,
    pub expires: u64,
    /// SEP-24 transaction reference (sha256 of the anchor's transaction id), if any.
    pub sep24_ref: Option<BytesN<32>>,
    /// Protocol fee taken from `amount` on release, fixed when the intent is made.
    pub fee: i128,
    /// Frozen until the panel resolves it (or the seller releases, or a proof arrives).
    pub disputed: bool,
    /// Empty, or the one place the USDC goes instead of the recipient's wallet.
    pub onward: Vec<Onward>,
}

/// SEP-24 status kept on-chain, so the anchor server needs no database.
#[contracttype]
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
#[repr(u32)]
pub enum RefState {
    Pending = 1,
    Completed = 2,
    Cancelled = 3,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct RefStatus {
    pub intent_id: u64,
    pub state: RefState,
    pub amount: i128,
    pub fiat_due: i128,
    pub fee: i128,
    pub disputed: bool,
    pub updated: u64,
}

#[contracttype]
#[derive(Clone, Debug, Default, Eq, PartialEq)]
pub struct Reputation {
    pub fills: u32,
    pub volume: i128,
    /// Sum of seconds from reservation to release, over `fills`.
    pub secs: u64,
    /// Seller side: disputes the panel decided against them. Buyer side: their payments proven
    /// reversed after the release and not repaid (`prove_reversal`).
    pub lost: u32,
    /// Buyer side: orders left to expire or lost to the panel since `strike_at`.
    pub strikes: u32,
    pub strike_at: u64,
}

/// A Reclaim claim as returned by the js-sdk (`proof.claimData` + its signatures).
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Proof {
    pub provider: Bytes,
    pub parameters: Bytes,
    /// Canonical JSON context (sorted keys, no spaces), exactly as signed.
    pub context: Bytes,
    /// Claim owner, 0x-hex address string.
    pub owner: Bytes,
    pub timestamp_s: u32,
    pub epoch: u32,
    /// Each r || s || v (v = 27/28 or 0/1), one per attestor.
    pub signatures: Vec<BytesN<65>>,
}

#[contracttype]
enum Key {
    Config,
    Provider(Symbol),
    Offer(u64),
    Intent(u64),
    NextOffer,
    NextIntent,
    Used(BytesN<32>),
    Rep(Address),
    /// Completed purchases per buyer (recipient), for tiered limits.
    Buyer(Address),
    /// SEP-24 status, namespaced by the intent caller (the anchor) so nobody can claim its refs.
    Ref(Address, BytesN<32>),
    /// Open intent id per (caller, recipient). One at a time limits free liquidity locking;
    /// scoping by caller means a stranger's intents cannot lock a recipient out of the anchor.
    Open(Address, Address),
    Evidence(u64),
    Votes(u64),
    /// Members drawn for one dispute.
    Panel(u64),
    Pool,
    Juror(Address),
    /// The cash-out offer a remittance intent became.
    Onward(u64),
    Totals,
    /// Payment terms of a Trustless Work escrow, keyed by the seller who funded it.
    Escrow(Address, Address),
    /// Trustless Work's platform address, passed to escrows when resolving a dispute.
    TwPlatform,
    /// Seconds the seller has to dispute an optimistic "I paid" on this offer (opt-in).
    Optimistic(u64),
    /// When the buyer said they paid, for intents on optimistic offers.
    Claimed(u64),
    /// USDC held back from fees to cover losses.
    Insurance,
    Ruling(u64),
    /// The first round's panel and votes, once an order is appealed.
    FirstPanel(u64),
    FirstVotes(u64),
    /// Insurance a seller's own sales paid in, and so the most it can pay their buyers.
    Covered(Address),
    /// Commit-reveal: each juror's sealed vote for the current round, and when the first came.
    Commits(u64),
    CommitAt(u64),
    /// Anti-griefing, opt-in per offer: the share (bps) of an order its buyer locks while it is open.
    BuyerDeposit(u64),
    /// The deposit an open intent's buyer locked: back when the order ends any other way,
    /// the seller's when the buyer lets it expire or loses it to the panel.
    Deposit(u64),
    /// Mediation: a split of a disputed order one side proposed, waiting for the other.
    Split(u64),
    /// Share (bps) of a buyer's limit usable on a rail, by how easily its payments reverse.
    RailRisk(Symbol),
    /// Post-settlement hook: a contract the buyer named to receive the USDC (swap, deposit, pay).
    Hook(u64),
    /// Extra price sources for a currency, or for `USDC` (the peg).
    Guard(Symbol),
    /// Where an intent's USDC goes instead of the recipient's wallet, as a (muxed) strkey.
    Payout(u64),
    /// Purchases settled by a proof, per buyer and rail: what raises their limit on that rail.
    RailFills(Address, Symbol),
    /// The payment that settled an order, kept so its reversal can be proven.
    Receipt(u64),
    /// An order whose payment was proven reversed, until the buyer repays it.
    Reversal(u64),
    /// How to read a rail's claim that a payment was reversed.
    ReversalSpec(Symbol),
    /// Payment terms of one milestone of a Trustless Work multi-release escrow.
    Milestone(Address, Address, u32),
    /// The randomness beacon's public key, fixed when the contract is deployed.
    Beacon,
    /// A dispute's eligible jurors, until its beacon round draws the panel.
    Draw(u64),
    Manager(u64),
    RailGuard(Symbol),
    RailHalted(Symbol),
    /// USDC reserved on a rail: the clock hour, and the total in it.
    RailUse(Symbol),
}

/// The payment a settled order was released for.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Receipt {
    pub seller: Address,
    pub buyer: Address,
    pub amount: i128,
    pub provider: Symbol,
    pub payee_hash: BytesN<32>,
    pub payment_id: Bytes,
    pub at: u64,
}

/// A payment was clawed back after its USDC was released. `paid` went to the seller from insurance.
#[contractevent]
pub struct ReversalProven {
    #[topic]
    pub intent_id: u64,
    pub seller: Address,
    pub buyer: Address,
    pub paid: i128,
}

#[contractevent]
pub struct ReversalRepaid {
    #[topic]
    pub intent_id: u64,
    pub by: Address,
    pub amount: i128,
}

#[contractevent]
pub struct JurorsDrawn {
    #[topic]
    pub intent_id: u64,
    pub panel: Vec<Address>,
}

/// A proof settled the rail's canary offer: its attestors or provider can no longer be trusted.
#[contractevent]
pub struct RailHalt {
    #[topic]
    pub provider: Symbol,
    pub intent_id: u64,
}

#[contractevent]
pub struct MilestoneProven {
    #[topic]
    pub escrow: Address,
    pub index: u32,
    pub seller: Address,
    pub payment_id: Bytes,
}

/// A post-settlement hook ran: `pulled` is what it took, the rest went to the buyer.
#[contractevent]
pub struct HookCalled {
    #[topic]
    pub intent_id: u64,
    pub hook: Address,
    pub ok: bool,
    pub pulled: i128,
}

#[contractevent]
pub struct EscrowResolved {
    #[topic]
    pub escrow: Address,
    pub to: Address,
    pub amount: i128,
}

#[contractevent]
pub struct PaymentClaimed {
    #[topic]
    pub intent_id: u64,
    pub by: Address,
    pub until: u64,
}

#[contractevent]
pub struct Ruled {
    #[topic]
    pub intent_id: u64,
    pub to_buyer: bool,
    pub final_at: u64,
}

#[contractevent]
pub struct Appealed {
    #[topic]
    pub intent_id: u64,
    pub by: Address,
    pub bond: i128,
}

#[contractevent]
pub struct InsurancePaid {
    pub to: Address,
    pub amount: i128,
}

#[contractevent]
pub struct OfferCreated {
    #[topic]
    pub offer_id: u64,
    pub seller: Address,
    pub currency: Symbol,
    pub price_e7: i128,
    pub amount: i128,
}

#[contractevent]
pub struct IntentSignaled {
    #[topic]
    pub intent_id: u64,
    pub offer_id: u64,
    pub recipient: Address,
    pub amount: i128,
    pub fiat_due: i128,
}

#[contractevent]
pub struct IntentFulfilled {
    #[topic]
    pub intent_id: u64,
    pub recipient: Address,
    pub amount: i128,
    pub payment_id: Bytes,
}

#[contractevent]
pub struct IntentCancelled {
    #[topic]
    pub intent_id: u64,
}

#[contractevent]
pub struct IntentDisputed {
    #[topic]
    pub intent_id: u64,
    pub by: Address,
}

#[contractevent]
pub struct EvidenceAdded {
    #[topic]
    pub intent_id: u64,
    pub by: Address,
}

#[contractevent]
pub struct VoteCast {
    #[topic]
    pub intent_id: u64,
    pub arbiter: Address,
    pub to_buyer: bool,
}

#[contractevent]
pub struct BondSlashed {
    #[topic]
    pub intent_id: u64,
    pub seller: Address,
    pub amount: i128,
}

/// A Trustless Work escrow whose release waits on a proven bank transfer. The anchor is the
/// escrow's approver and release signer; it approves only once `paid` is set here, under the
/// seller that deployed and funded the escrow.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct EscrowTerms {
    /// Pinned at registration, as offers pin theirs.
    pub spec: ProviderSpec,
    pub payee_hash: BytesN<32>,
    pub currency: Symbol,
    pub fiat_due: i128,
    pub created: u64,
    pub paid: Option<Bytes>,
}

#[contractevent]
pub struct EscrowProven {
    #[topic]
    pub escrow: Address,
    pub seller: Address,
    pub payment_id: Bytes,
}

#[contract]
pub struct Ramp;

fn cfg(env: &Env) -> Config {
    env.storage().instance().extend_ttl(TTL_LOW, TTL_BUMP);
    env.storage().instance().get(&Key::Config).unwrap()
}

fn load<T: soroban_sdk::TryFromVal<Env, soroban_sdk::Val>>(env: &Env, key: &Key) -> T {
    env.storage()
        .persistent()
        .get(key)
        .unwrap_or_else(|| panic_with_error!(env, Error::NotFound))
}

fn save<T: soroban_sdk::IntoVal<Env, soroban_sdk::Val>>(env: &Env, key: &Key, v: &T) {
    env.storage().persistent().set(key, v);
    env.storage().persistent().extend_ttl(key, TTL_LOW, TTL_BUMP);
}

fn next_id(env: &Env, key: Key) -> u64 {
    let id: u64 = env.storage().instance().get(&key).unwrap_or(0);
    env.storage().instance().set(&key, &(id + 1));
    id
}

fn set_ref(env: &Env, i: &Intent, intent_id: u64, state: RefState) {
    if let Some(r) = &i.sep24_ref {
        let st = RefStatus { intent_id, state, amount: i.amount, fiat_due: i.fiat_due, fee: i.fee, disputed: i.disputed, updated: env.ledger().timestamp() };
        save(env, &Key::Ref(i.caller.clone(), r.clone()), &st);
    }
}

fn copy<'a>(env: &Env, b: &Bytes, buf: &'a mut [u8; proof::MAX_FIELD]) -> &'a [u8] {
    let n = b.len() as usize;
    if n > proof::MAX_FIELD {
        panic_with_error!(env, Error::FieldTooLarge);
    }
    b.copy_into_slice(&mut buf[..n]);
    &buf[..n]
}

/// A top-level context field (`providerHash`, `contextMessage`).
fn field<'a>(env: &Env, ctx: &'a [u8], key: &[u8]) -> &'a [u8] {
    proof::json_str(ctx, key).unwrap_or_else(|| panic_with_error!(env, Error::MissingField))
}

/// A value the provider extracted from the bank's response (`extractedParameters.<key>`).
fn param<'a>(env: &Env, ctx: &'a [u8], key: &Bytes) -> &'a [u8] {
    let mut k = [0u8; 64];
    let n = key.len() as usize;
    if n > k.len() {
        panic_with_error!(env, Error::FieldTooLarge);
    }
    key.copy_into_slice(&mut k[..n]);
    proof::json_param(ctx, &k[..n]).unwrap_or_else(|| panic_with_error!(env, Error::MissingField))
}

/// Oldest the newest oracle record may be. Forex feeds pause over the weekend.
const ORACLE_MAX_AGE: u64 = 3 * 86_400;

/// Records averaged into the reference price (Reflector forex updates every 5 minutes).
const TWAP_RECORDS: u32 = 5;

/// Reflector forex quotes USD per 1 unit of `currency`; we want `currency` per 1 USDC.
/// Time-weighted average of the last few records (newest first): each price counts for as
/// long as it was the current one, so one bad update cannot move the band.
fn fair_price_e7(env: &Env, c: &Config, currency: &Symbol) -> i128 {
    fair_price_res(env, c, currency).unwrap_or_else(|e| panic_with_error!(env, e))
}

/// The same, or None when the feed is missing, stale, failing or refused by a guard: for
/// callers that must not fail with the oracle (a buyer's proven remittance still settles).
fn fair_price_opt(env: &Env, c: &Config, currency: &Symbol) -> Option<i128> {
    fair_price_res(env, c, currency).ok()
}

fn fair_price_res(env: &Env, c: &Config, currency: &Symbol) -> Result<i128, Error> {
    // every price assumes 1 USDC = 1 USD: with a peg guard set, that is checked first
    guard_check(env, &Symbol::new(env, "USDC"), USD_SCALE, 0)?;
    // Reflector quotes in USD, so it has no USD feed: a USD offer is priced against 1.00
    if *currency == symbol_short!("USD") {
        return Ok(PRICE_SCALE);
    }
    let (sum_w, sum_pw, d) = twap(env, c, currency).ok_or(Error::NoOraclePrice)?;
    let tens = 10i128.pow(d);
    guard_check(env, currency, sum_pw / sum_w * USD_SCALE / tens, 1)?;
    Ok(tens * PRICE_SCALE * sum_w / sum_pw)
}

/// Most sources a guard may name: each one is a cross-contract read on every priced call.
const MAX_SOURCES: u32 = 4;

/// The admin's extra sources for `key`, if any: refuses when fewer than `quorum` are fresh
/// (`primary` = 1 when the primary feed already counts) or one strays from `reference`
/// (USD per unit, USD_SCALE) by more than `max_div_bps`. No guard: nothing to check, as in v1.4.
fn guard_check(env: &Env, key: &Symbol, reference: i128, primary: u32) -> Result<(), Error> {
    let Some(g) = env.storage().persistent().get::<Key, Guard>(&Key::Guard(key.clone())) else {
        return Ok(());
    };
    let ps = oracle::fresh(env, &g);
    if primary + ps.len() < g.quorum {
        return Err(Error::OracleQuorum);
    }
    for p in ps.iter() {
        if (p - reference).abs().saturating_mul(10_000) > reference * g.max_div_bps as i128 {
            // only the USDC peg has no primary feed
            return Err(if primary == 0 { Error::Depegged } else { Error::OracleDiverged });
        }
    }
    Ok(())
}

/// Time-weighted sums of the primary feed for `currency`: (weights, price x weight, decimals),
/// or None when the feed is missing, stale or failing.
fn twap(env: &Env, c: &Config, currency: &Symbol) -> Option<(i128, i128, u32)> {
    let o = ReflectorClient::new(env, &c.oracle);
    let now = env.ledger().timestamp();
    let asset = Asset::Other(currency.clone());
    let (mut sum_w, mut sum_pw, mut newest) = (0i128, 0i128, 0u64);
    if let Some(ps) = o.try_prices(&asset, &TWAP_RECORDS).ok().and_then(|r| r.ok()).flatten() {
        let mut until = now;
        for p in ps.iter().take(TWAP_RECORDS as usize) {
            if p.price > 0 {
                let w = until.saturating_sub(p.timestamp).max(1) as i128;
                sum_w += w;
                sum_pw += p.price * w;
                until = p.timestamp.min(until);
                newest = newest.max(p.timestamp);
            }
        }
    }
    if sum_w == 0 {
        let p = o.try_lastprice(&asset).ok().and_then(|r| r.ok()).flatten()?;
        sum_w = 1;
        sum_pw = p.price;
        newest = p.timestamp;
    }
    // a feed that stopped updating must not keep pricing orders (forex pauses at weekends,
    // hence the long allowance)
    if now > newest + ORACLE_MAX_AGE || sum_pw <= 0 {
        return None;
    }
    let d = o.try_decimals().ok().and_then(|r| r.ok())?;
    Some((sum_w, sum_pw, d))
}

fn commitment(env: &Env, arbiter: &Address, intent_id: u64, to_buyer: bool, salt: &BytesN<32>) -> BytesN<32> {
    let mut b = arbiter.clone().to_xdr(env);
    b.extend_from_array(&intent_id.to_be_bytes());
    b.push_back(to_buyer as u8);
    b.append(&Bytes::from(salt.clone()));
    env.crypto().sha256(&b).into()
}

/// The checks every juror action shares: a disputed order, a member of its current panel, and
/// no first-round ruling waiting out its appeal window. Returns the panel.
fn juror_check(env: &Env, arbiter: &Address, intent_id: u64) -> Vec<Address> {
    let i: Intent = load(env, &Key::Intent(intent_id));
    if !i.disputed {
        panic_with_error!(env, Error::NotDisputed);
    }
    let panel: Vec<Address> = env.storage().persistent().get(&Key::Panel(intent_id)).unwrap_or(Vec::new(env));
    if !panel.contains(arbiter) {
        panic_with_error!(env, Error::NotArbiter);
    }
    if let Some(r) = env.storage().persistent().get::<Key, Ruling>(&Key::Ruling(intent_id)) {
        if r.appellant.is_none() {
            panic_with_error!(env, Error::Ruled);
        }
    }
    panel
}

fn reveal_open(env: &Env, intent_id: u64, panel: &Vec<Address>, commits: &Map<Address, BytesN<32>>) -> bool {
    commits.len() >= panel.len()
        || env.storage().persistent().get::<Key, u64>(&Key::CommitAt(intent_id)).is_some_and(|at| env.ledger().timestamp() >= at + COMMIT_WINDOW)
}

/// Most USDC `recipient` may reserve on a rail. Only purchases proven on that same rail raise it
/// (a free demo-rail history buys no credit on PayPal), and a rail where payments can be clawed
/// back (card-funded wallets, PayPal goods) gives a smaller share of it (`set_rail_risk`).
fn rail_limit(env: &Env, c: &Config, recipient: &Address, provider: &Symbol) -> i128 {
    let st = env.storage().persistent();
    let fills: u32 = st.get(&Key::RailFills(recipient.clone(), provider.clone())).unwrap_or(0);
    let risk: u32 = st.get(&Key::RailRisk(provider.clone())).unwrap_or(10_000);
    (c.base_limit * (1 + fills as i128)).min(c.max_limit) * risk as i128 / 10_000
}

/// Refuses a new order on a halted rail, or past its hourly cap. The cap counts reservations, so it
/// bounds what a broken rail could release in an hour without ever refusing a payment made.
/// ponytail: a cancelled order still counts, so unpaid orders can use an hour's cap up; the
/// per-buyer limit, the strikes and the anchor's gate bound that.
fn rail_admits(env: &Env, provider: &Symbol, amount: i128) {
    let st = env.storage().persistent();
    if st.has(&Key::RailHalted(provider.clone())) {
        panic_with_error!(env, Error::RailHalted);
    }
    let cap = st.get::<Key, RailGuard>(&Key::RailGuard(provider.clone())).map_or(0, |g| g.hourly_cap);
    if cap == 0 {
        return;
    }
    let (k, hour) = (Key::RailUse(provider.clone()), env.ledger().timestamp() / 3_600);
    let used = st.get::<Key, (u64, i128)>(&k).filter(|u| u.0 == hour).map_or(0, |u| u.1) + amount;
    if used > cap {
        panic_with_error!(env, Error::RailCap);
    }
    save(env, &k, &(hour, used));
}

/// An order the buyer let expire, or lost to the panel. Three in a day: 24 hours off.
fn strike(env: &Env, buyer: &Address) {
    let key = Key::Buyer(buyer.clone());
    let mut r: Reputation = env.storage().persistent().get(&key).unwrap_or_default();
    let now = env.ledger().timestamp();
    if now >= r.strike_at + STRIKE_WINDOW {
        r.strikes = 0;
    }
    r.strikes += 1;
    r.strike_at = now;
    save(env, &key, &r);
}

fn float_price(env: &Env, c: &Config, currency: &Symbol, premium_bps: i32) -> i128 {
    if premium_bps.unsigned_abs() > c.band_bps {
        panic_with_error!(env, Error::PriceOutOfBand);
    }
    fair_price_e7(env, c, currency) * (10_000 + premium_bps as i128) / 10_000
}

/// What a buyer pays per USDC right now: the fixed price, or oracle + premium.
fn price_of(env: &Env, c: &Config, o: &Offer) -> i128 {
    match o.premium_bps {
        Some(p) => float_price(env, c, &o.currency, p),
        None => o.price_e7,
    }
}

fn count(env: &Env, f: impl FnOnce(&mut Totals)) {
    let mut t: Totals = env.storage().persistent().get(&Key::Totals).unwrap_or_default();
    f(&mut t);
    save(env, &Key::Totals, &t);
}

/// Coherence: pool jurors who voted against the ruling lose JUROR_SLASH_BPS of their stake,
/// shared by the pool jurors who voted with it. Standing arbiters hold no stake and are
/// skipped; with no staked juror on the winning side nothing is slashed.
fn reward_coherence(env: &Env, winners: &Vec<Address>, losers: &Vec<Address>) {
    let staked = |a: &Address| env.storage().persistent().get::<Key, Juror>(&Key::Juror(a.clone()));
    let mut paid = Vec::new(env);
    for a in winners.iter() {
        if staked(&a).is_some() {
            paid.push_back(a);
        }
    }
    if paid.is_empty() {
        return;
    }
    let mut pot = 0i128;
    for a in losers.iter() {
        if let Some(mut j) = staked(&a) {
            let cut = j.stake * JUROR_SLASH_BPS / 10_000;
            j.stake -= cut;
            pot += cut;
            save(env, &Key::Juror(a), &j);
        }
    }
    let share = pot / paid.len() as i128;
    for (n, a) in paid.iter().enumerate() {
        let mut j = staked(&a).unwrap();
        // the first winner also takes the rounding remainder, so no stroop is lost
        j.stake += share + if n == 0 { pot - share * paid.len() as i128 } else { 0 };
        save(env, &Key::Juror(a), &j);
    }
}

/// Starts a panel for a dispute, and returns how many seats it will have. Never a party to the
/// order. With no more than PANEL_SIZE eligible staked jurors there is nothing to draw: they all
/// sit, topped up from the admin's standing arbiters. With more, they wait for a beacon round
/// (`draw_jurors`). The draw is not made here because the caller could look at it and revert.
fn call_panel(env: &Env, c: &Config, intent_id: u64, i: &Intent, o: &Offer, exclude: &Vec<Address>) -> u32 {
    let pool: Vec<Address> = env.storage().persistent().get(&Key::Pool).unwrap_or(Vec::new(env));
    let now = env.ledger().timestamp();
    let (mut jurors, mut weights) = (Vec::new(env), Vec::new(env));
    for a in pool.iter() {
        let mut j: Juror = load(env, &Key::Juror(a.clone()));
        // an appeal is heard by jurors who did not sit on the first panel
        if !is_party(&a, i, o) && !exclude.contains(&a) && now >= j.since + JUROR_WARMUP {
            // held until the draw: a juror who could leave could steer it
            j.cases += 1;
            save(env, &Key::Juror(a.clone()), &j);
            jurors.push_back(a);
            weights.push_back(j.stake.max(1) as u64);
        }
    }
    if jurors.len() > PANEL_SIZE {
        env.storage().persistent().remove(&Key::Panel(intent_id));
        save(env, &Key::Draw(intent_id), &Draw { round: beacon::round_at(now + DRAW_DELAY), jurors, weights });
        return PANEL_SIZE;
    }
    add_arbiters(c, &mut jurors, i, o, exclude);
    save(env, &Key::Panel(intent_id), &jurors);
    jurors.len()
}

fn is_party(a: &Address, i: &Intent, o: &Offer) -> bool {
    *a == i.caller || *a == i.recipient || *a == o.seller
}

fn add_arbiters(c: &Config, panel: &mut Vec<Address>, i: &Intent, o: &Offer, exclude: &Vec<Address>) {
    for a in c.arbiters.iter() {
        if panel.len() < PANEL_SIZE && !is_party(&a, i, o) && !exclude.contains(&a) && !panel.contains(&a) {
            panel.push_back(a);
        }
    }
}

/// One case fewer for each of `jurors` still in the pool.
fn free_jurors(env: &Env, jurors: &Vec<Address>) {
    for a in jurors.iter() {
        let jk = Key::Juror(a);
        if let Some(mut j) = env.storage().persistent().get::<Key, Juror>(&jk) {
            j.cases = j.cases.saturating_sub(1);
            save(env, &jk, &j);
        }
    }
}

/// Carries out a final dispute outcome. Jurors of every round are judged against it, so a
/// first panel overturned on appeal is the one slashed. A buyer the panel rules for gets 10%
/// of the order from the seller's bond, and the insurance pool tops up what the bond lacks:
/// the pool pays by rule, not by anyone's decision.
fn execute(env: &Env, intent_id: u64, i: &Intent, to_buyer: bool) {
    let c = cfg(env);
    let t = token::Client::new(env, &c.usdc);
    let me = env.current_contract_address();
    // one pot across both rounds: a first panel that ruled against the final outcome pays the
    // jurors who got it right, even if none of them sat on that first panel
    let (mut won, mut lost) = (Vec::new(env), Vec::new(env));
    for key in [Key::Votes(intent_id), Key::FirstVotes(intent_id)] {
        if let Some(v) = env.storage().persistent().get::<Key, Votes>(&key) {
            let (w, l) = if to_buyer { (v.buyer, v.seller) } else { (v.seller, v.buyer) };
            won.append(&w);
            lost.append(&l);
        }
    }
    reward_coherence(env, &won, &lost);
    if let Some(r) = env.storage().persistent().get::<Key, Ruling>(&Key::Ruling(intent_id)) {
        if let Some(by) = r.appellant {
            if r.to_buyer != to_buyer {
                refund_bond(env, &by, r.appeal_bond);
            } else {
                let pool: i128 = env.storage().instance().get(&Key::Insurance).unwrap_or(0);
                env.storage().instance().set(&Key::Insurance, &(pool + r.appeal_bond));
            }
        }
        // settled here: close() must not refund the bond a second time
        env.storage().persistent().remove(&Key::Ruling(intent_id));
    }
    let pool: i128 = env.storage().instance().get(&Key::Insurance).unwrap_or(0);
    if !to_buyer {
        return unwind(env, intent_id, i, true);
    }
    let mut o: Offer = load(env, &Key::Offer(i.offer_id));
    let owed = i.amount * SLASH_BPS / 10_000;
    let slash = o.bond.min(owed);
    // capped by what this seller's own sales paid into the pool: a seller and buyer acting
    // together can only get back insurance they funded themselves, never drain the pool
    let ck = Key::Covered(o.seller.clone());
    let covered: i128 = env.storage().persistent().get(&ck).unwrap_or(0);
    let topup = pool.min(owed - slash).min(covered);
    save(env, &ck, &(covered - topup));
    o.bond -= slash;
    save(env, &Key::Offer(i.offer_id), &o);
    env.storage().instance().set(&Key::Insurance, &(pool - topup));
    let rk = Key::Rep(o.seller.clone());
    let mut rep: Reputation = env.storage().persistent().get(&rk).unwrap_or_default();
    rep.lost += 1;
    save(env, &rk, &rep);
    // a panel ruling is not proof of payment: it does not raise the buyer's limit, so a
    // captured panel cannot ratchet sock-puppet limits up
    settle(env, intent_id, i, Bytes::from_slice(env, b"panel"), false);
    if slash > 0 {
        t.transfer(&me, &i.recipient, &slash);
        BondSlashed { intent_id, seller: o.seller, amount: slash }.publish(env);
    }
    if topup > 0 {
        t.transfer(&me, &i.recipient, &topup);
        InsurancePaid { to: i.recipient.clone(), amount: topup }.publish(env);
    }
}

/// Returns an appeal bond. An appellant who cannot receive it (no USDC trustline) must not be
/// able to block the order from settling, so a failed refund goes to the insurance pool.
fn refund_bond(env: &Env, to: &Address, bond: i128) {
    let t = token::Client::new(env, &cfg(env).usdc);
    if !matches!(t.try_transfer(&env.current_contract_address(), to, &bond), Ok(Ok(()))) {
        let pool: i128 = env.storage().instance().get(&Key::Insurance).unwrap_or(0);
        env.storage().instance().set(&Key::Insurance, &(pool + bond));
    }
}

fn bump_rep(env: &Env, key: Key, amount: i128, secs: u64) {
    let mut rep: Reputation = env.storage().persistent().get(&key).unwrap_or_default();
    rep.fills += 1;
    rep.volume += amount;
    rep.secs += secs;
    save(env, &key, &rep);
}

/// A split gives away part of someone's money, so only the two owners agree to one: the
/// recipient and the seller. The caller (an anchor acting for the buyer) cannot.
fn split_party(env: &Env, by: &Address, i: &Intent, o: &Offer) {
    if *by != i.recipient && *by != o.seller {
        panic_with_error!(env, Error::NotParty);
    }
}

fn party(env: &Env, by: &Address, i: &Intent, o: &Offer) {
    if *by != i.caller && *by != i.recipient && *by != o.seller {
        panic_with_error!(env, Error::NotParty);
    }
}

/// Pays out an intent to its buyer: fee to the protocol, the rest to the recipient.
/// If the fee cannot be delivered (say `fee_to` lost its USDC trustline), the fee is waived:
/// nothing the admin does can block a buyer's release.
/// `proven`: settled by a proof or the arbiter. Only those count toward the buyer's limit, so a
/// seller releasing to a sock-puppet buyer cannot farm limits.
fn settle(env: &Env, intent_id: u64, i: &Intent, payment_id: Bytes, proven: bool) {
    let hook: Option<Address> = env.storage().persistent().get(&Key::Hook(intent_id));
    let to: Option<String> = env.storage().persistent().get(&Key::Payout(intent_id));
    let mut o: Offer = load(env, &Key::Offer(i.offer_id));
    o.locked -= i.amount;
    o.sold += i.amount;
    save(env, &Key::Offer(i.offer_id), &o);
    close(env, intent_id, i);
    count(env, |t| {
        t.settled += 1;
        t.volume += i.amount;
    });
    let secs = env.ledger().timestamp().saturating_sub(i.created);
    bump_rep(env, Key::Rep(o.seller.clone()), i.amount, secs);
    if proven {
        bump_rep(env, Key::Buyer(i.recipient.clone()), i.amount, secs);
        let k = Key::RailFills(i.recipient.clone(), o.provider.clone());
        let fills: u32 = env.storage().persistent().get(&k).unwrap_or(0);
        save(env, &k, &(fills + 1));
    }
    let c = cfg(env);
    let t = token::Client::new(env, &c.usdc);
    let me = env.current_contract_address();
    let ins = i.fee * INSURANCE_BPS / 10_000;
    let fee = if i.fee > 0 && matches!(t.try_transfer(&me, &c.fee_to, &(i.fee - ins)), Ok(Ok(()))) { i.fee } else { 0 };
    if fee > 0 {
        let pool: i128 = env.storage().instance().get(&Key::Insurance).unwrap_or(0);
        env.storage().instance().set(&Key::Insurance, &(pool + ins));
        let ck = Key::Covered(o.seller.clone());
        let mine: i128 = env.storage().persistent().get(&ck).unwrap_or(0);
        save(env, &ck, &(mine + ins));
    }
    let mut done = i.clone();
    done.fee = fee;
    set_ref(env, &done, intent_id, RefState::Completed);
    let net = i.amount - fee;
    match i.onward.first() {
        // remittance: the USDC never leaves escrow; it becomes the recipient's cash-out offer,
        // floating at the oracle rate so it never goes stale, refundable after REMIT_TTL
        Some(w) => {
            let spec: ProviderSpec = load(env, &Key::Provider(w.provider.clone()));
            // the offer floats, so this is only its starting quote: with the oracle down the
            // buyer's proven payment still settles, and the offer waits for the feed to return
            let price_e7 = fair_price_opt(env, &c, &w.currency).unwrap_or(0);
            let id = next_id(env, Key::NextOffer);
            let offer = Offer {
                seller: i.recipient.clone(),
                currency: w.currency.clone(),
                price_e7,
                provider: w.provider.clone(),
                spec,
                payee_hash: w.payee_hash.clone(),
                payee_box: w.payee_box.clone(),
                available: net,
                locked: 0,
                bond: 0,
                min_order: 0,
                max_order: 0,
                gate: o.gate.clone(),
                premium_bps: Some(0),
                paused: false,
                expires: env.ledger().timestamp() + REMIT_TTL,
                sold: 0,
                closed: false,
            };
            save(env, &Key::Offer(id), &offer);
            save(env, &Key::Onward(intent_id), &id);
            OfferCreated { offer_id: id, seller: i.recipient.clone(), currency: w.currency.clone(), price_e7, amount: net }.publish(env);
        }
        None => pay_out(env, intent_id, &i.recipient, net, hook, to),
    }
    IntentFulfilled { intent_id, recipient: i.recipient.clone(), amount: net, payment_id }.publish(env);
}

/// Pays the buyer, through their hook if they named one: the hook may pull up to `net` with
/// `transfer_from` inside `on_settle(intent_id, recipient, amount)`. Whatever it does not pull,
/// and everything if it fails (its changes roll back), goes to the recipient directly, so a
/// broken hook can never hold up a settlement or keep the buyer's USDC. The rest goes to the
/// muxed destination the buyer named (`set_payout`), if any.
fn pay_out(env: &Env, intent_id: u64, recipient: &Address, net: i128, hook: Option<Address>, to: Option<String>) {
    let t = token::Client::new(env, &cfg(env).usdc);
    let me = env.current_contract_address();
    let mut left = net;
    if let Some(h) = hook {
        let exp = env.ledger().sequence() + 1;
        t.approve(&me, &h, &net, &exp);
        let args: Vec<Val> = Vec::from_array(env, [intent_id.into_val(env), recipient.into_val(env), net.into_val(env)]);
        let ok = matches!(env.try_invoke_contract::<Val, soroban_sdk::Error>(&h, &Symbol::new(env, "on_settle"), args), Ok(Ok(_)));
        left = t.allowance(&me, &h);
        t.approve(&me, &h, &0, &exp);
        HookCalled { intent_id, hook: h, ok, pulled: net - left }.publish(env);
    }
    if left > 0 {
        // a destination that cannot take the USDC (no trustline) falls back to the recipient,
        // so it can never hold up a settlement either
        let sent = to.is_some_and(|s| matches!(t.try_transfer(&me, &MuxedAddress::from_string(&s), &left), Ok(Ok(()))));
        if !sent {
            t.transfer(&me, recipient, &left);
        }
    }
}

/// Returns an intent's USDC to its offer. `strike`: the buyer let it expire or lost it.
fn unwind(env: &Env, intent_id: u64, i: &Intent, strike_buyer: bool) {
    if strike_buyer {
        strike(env, &i.recipient);
    }
    let mut o: Offer = load(env, &Key::Offer(i.offer_id));
    // the buyer let it expire or lost it: their deposit compensates the seller for the lock
    if strike_buyer {
        if let Some(d) = env.storage().persistent().get::<Key, Deposit>(&Key::Deposit(intent_id)) {
            token::Client::new(env, &cfg(env).usdc).transfer(&env.current_contract_address(), &o.seller, &d.amount);
            env.storage().persistent().remove(&Key::Deposit(intent_id));
        }
    }
    o.locked -= i.amount;
    o.available += i.amount;
    save(env, &Key::Offer(i.offer_id), &o);
    close(env, intent_id, i);
    set_ref(env, i, intent_id, RefState::Cancelled);
    IntentCancelled { intent_id }.publish(env);
}

fn close(env: &Env, intent_id: u64, i: &Intent) {
    // any other ending (settled, released, cancelled in time, ruled for the buyer): deposit back
    if let Some(d) = env.storage().persistent().get::<Key, Deposit>(&Key::Deposit(intent_id)) {
        token::Client::new(env, &cfg(env).usdc).transfer(&env.current_contract_address(), &d.by, &d.amount);
        env.storage().persistent().remove(&Key::Deposit(intent_id));
    }
    env.storage().persistent().remove(&Key::Intent(intent_id));
    env.storage().persistent().remove(&Key::Claimed(intent_id));
    env.storage().persistent().remove(&Key::Split(intent_id));
    env.storage().persistent().remove(&Key::Hook(intent_id));
    env.storage().persistent().remove(&Key::Payout(intent_id));
    env.storage().persistent().remove(&Key::Open(i.caller.clone(), i.recipient.clone()));
    // the case is over however it ended: its jurors are free to leave the pool again
    let mut panel: Vec<Address> = env.storage().persistent().get(&Key::Panel(intent_id)).unwrap_or(Vec::new(env));
    if let Some(first) = env.storage().persistent().get::<Key, Vec<Address>>(&Key::FirstPanel(intent_id)) {
        panel.append(&first);
    }
    // a case that ends another way (a late proof) returns an appeal bond to whoever posted it
    if let Some(r) = env.storage().persistent().get::<Key, Ruling>(&Key::Ruling(intent_id)) {
        if let Some(by) = r.appellant {
            refund_bond(env, &by, r.appeal_bond);
        }
        env.storage().persistent().remove(&Key::Ruling(intent_id));
    }
    if let Some(d) = env.storage().persistent().get::<Key, Draw>(&Key::Draw(intent_id)) {
        panel.append(&d.jurors);
        env.storage().persistent().remove(&Key::Draw(intent_id));
    }
    free_jurors(env, &panel);
}

fn check_band(env: &Env, c: &Config, currency: &Symbol, price_e7: i128) {
    let fair = fair_price_e7(env, c, currency);
    if (price_e7 - fair).abs() * 10_000 > fair * c.band_bps as i128 {
        panic_with_error!(env, Error::PriceOutOfBand);
    }
}

fn fiat_due(amount: i128, price_e7: i128, decimals: u32) -> i128 {
    // ceil(amount/1e7 * price_e7/1e7 * 10^decimals), rounding in the seller's favour
    let num = amount * price_e7 * 10i128.pow(decimals);
    let den = USDC_UNIT * PRICE_SCALE;
    (num + den - 1) / den
}

/// Verifies a payment claim: attestor signatures, provider, context, payee, currency, amount,
/// payment time; then spends its nullifier so one transfer settles one thing, ever.
/// Returns the payment id and the amount paid.
#[allow(clippy::too_many_arguments)]
fn check_payment(env: &Env, ps: &Vec<Proof>, spec: &ProviderSpec, context: &[u8], payee_hash: &BytesN<32>, currency: &Symbol, min_paid: i128, created: u64) -> (Bytes, i128) {
    let env = env.clone();
    let p = verify_claims(&env, ps, &spec.attestors, spec.threshold);

    let mut buf = [0u8; proof::MAX_FIELD];
    let ctx = copy(&env, &p.context, &mut buf);
    let eq = |a: &[u8], b: &Bytes| Bytes::from_slice(&env, a) == *b;

    if !eq(field(&env, ctx, b"providerHash"), &spec.provider_hash) {
        panic_with_error!(&env, Error::WrongProvider);
    }
    if field(&env, ctx, b"contextMessage") != context {
        panic_with_error!(&env, Error::WrongIntent);
    }
    let payee = Bytes::from_slice(&env, param(&env, ctx, &spec.recipient_key));
    if env.crypto().keccak256(&payee).to_bytes() != *payee_hash {
        panic_with_error!(&env, Error::WrongRecipient);
    }
    if !spec.currency_key.is_empty() {
        let cur = param(&env, ctx, &spec.currency_key);
        if Symbol::new(&env, core::str::from_utf8(cur).unwrap_or("")) != *currency {
            panic_with_error!(&env, Error::WrongCurrency);
        }
    }
    let paid = proof::parse_decimal(param(&env, ctx, &spec.amount_key), spec.fiat_decimals)
        .unwrap_or_else(|| panic_with_error!(&env, Error::MissingField));
    if paid < min_paid {
        panic_with_error!(&env, Error::AmountTooLow);
    }
    // payment must not predate the intent (stops replaying an old, unrelated transfer)
    let paid_at = if spec.time_key.is_empty() {
        p.timestamp_s as u64
    } else {
        // unix seconds or milliseconds, or an ISO-8601 UTC time ("2026-12-20T06:25:14.000Z")
        let raw = param(&env, ctx, &spec.time_key);
        match proof::parse_decimal(raw, 0) {
            Some(t) if t > 100_000_000_000 => t as u64 / 1000,
            Some(t) => t as u64,
            None => proof::parse_iso8601(raw).unwrap_or_else(|| panic_with_error!(&env, Error::MissingField)),
        }
    };
    if paid_at + 300 < created {
        panic_with_error!(&env, Error::PaymentBeforeIntent);
    }
    // one off-chain payment can settle one intent, ever
    // keyed by the payee, not the provider version: re-registering a rail under a new
    // provider hash must not let the same transfer settle a second time
    let pid = param(&env, ctx, &spec.payment_id_key);
    let mut nb = Bytes::from_array(&env, &payee_hash.to_array());
    nb.push_back(b'|');
    nb.extend_from_slice(pid);
    let nullifier: BytesN<32> = env.crypto().keccak256(&nb).to_bytes();
    if env.storage().persistent().has(&Key::Used(nullifier.clone())) {
        panic_with_error!(&env, Error::PaymentAlreadyUsed);
    }
    save(&env, &Key::Used(nullifier), &true);
    (Bytes::from_slice(&env, pid), paid)
}

/// At least `threshold` distinct attestors of the rail must have signed the claim. Attestors that
/// ran their own TLS session sign the same provider, parameters and context at their own time, so
/// each one's signature comes in its own `Proof`: all of them must state the same claim. Once this
/// passes, every byte of the returned proof's `provider`, `parameters` and `context` is attested,
/// and its time is the earliest any of them signed.
fn verify_claims(env: &Env, ps: &Vec<Proof>, attestors: &Vec<BytesN<20>>, threshold: u32) -> Proof {
    let mut p = ps.first().unwrap_or_else(|| panic_with_error!(env, Error::UnknownAttestor));
    let mut seen: Vec<BytesN<20>> = Vec::new(env);
    for q in ps.iter() {
        if q.provider != p.provider || q.parameters != p.parameters || q.context != p.context {
            panic_with_error!(env, Error::ClaimIdentifierMismatch);
        }
        p.timestamp_s = p.timestamp_s.min(q.timestamp_s);
        recover_signers(env, &q, attestors, &mut seen);
    }
    if seen.len() < threshold.max(1) {
        panic_with_error!(env, Error::UnknownAttestor);
    }
    p
}

/// Rebuilds the claim's digest from its parts and adds each signer to `seen`; a signer who is not
/// one of `attestors` fails the claim.
fn recover_signers(env: &Env, p: &Proof, attestors: &Vec<BytesN<20>>, seen: &mut Vec<BytesN<20>>) {
    let mut pre = Bytes::new(env);
    pre.append(&p.provider);
    pre.push_back(b'\n');
    pre.append(&p.parameters);
    pre.push_back(b'\n');
    pre.append(&p.context);
    let identifier = env.crypto().keccak256(&pre).to_array();

    let mut owner = [0u8; proof::MAX_FIELD];
    let owner = copy(env, &p.owner, &mut owner);
    let mut payload = [0u8; 512];
    let n = proof::eip191_payload(&identifier, owner, p.timestamp_s, p.epoch, &mut payload)
        .unwrap_or_else(|| panic_with_error!(env, Error::FieldTooLarge));
    let digest = env
        .crypto()
        .keccak256(&Bytes::from_slice(env, &payload[..n]));

    for s in p.signatures.iter() {
        let sig = s.to_array();
        let mut rs = [0u8; 64];
        rs.copy_from_slice(&sig[..64]);
        let v = sig[64] as u32;
        let rec_id = if v >= 27 { v - 27 } else { v };
        let pk = env
            .crypto()
            .secp256k1_recover(&digest, &BytesN::from_array(env, &rs), rec_id)
            .to_array();
        // Ethereum address = last 20 bytes of keccak256(uncompressed pubkey without 0x04)
        let h = env
            .crypto()
            .keccak256(&Bytes::from_slice(env, &pk[1..]))
            .to_array();
        let mut a = [0u8; 20];
        a.copy_from_slice(&h[12..]);
        let addr = BytesN::from_array(env, &a);
        if !attestors.contains(&addr) {
            panic_with_error!(env, Error::UnknownAttestor);
        }
        if !seen.contains(&addr) {
            seen.push_back(addr);
        }
    }
}

/// `<escrow>:<seller>`, or `<escrow>:<seller>:<index>` for a milestone: what a claim for a
/// Trustless Work escrow must name. Terms someone else registers for the same escrow cannot
/// consume (and burn the nullifier of) the buyer's proof for the real seller's terms.
fn escrow_context<'a>(escrow: &Address, seller: &Address, index: Option<u32>, buf: &'a mut [u8; 134]) -> &'a [u8] {
    let mut n = 0;
    for a in [escrow, seller] {
        if n > 0 {
            buf[n] = b':';
            n += 1;
        }
        let a = a.to_string();
        let l = a.len() as usize;
        a.copy_into_slice(&mut buf[n..n + l]);
        n += l;
    }
    if let Some(i) = index {
        let mut d = [0u8; 20];
        let l = proof::write_u64(i as u64, &mut d);
        buf[n] = b':';
        buf[n + 1..n + 1 + l].copy_from_slice(&d[..l]);
        n += 1 + l;
    }
    &buf[..n]
}

/// Where a frozen Trustless Work escrow (or milestone) goes, by rule: to its receiver with a valid
/// payment proof, back to the seller with none after ESCROW_REFUND_AFTER. The seller must be the
/// one the escrow names in its engagement id (`titian:<seller>`, fixed at deploy), so look-alike
/// terms cannot collect the refund.
fn escrow_goes_to(env: &Env, t: &EscrowTerms, seller: Address, receiver: Address, engagement_id: &String, asset: &Address) -> Address {
    let mut eid = [0u8; 63];
    eid[..7].copy_from_slice(b"titian:");
    seller.to_string().copy_into_slice(&mut eid[7..]);
    if *engagement_id != String::from_bytes(env, &eid) {
        panic_with_error!(env, Error::NotParty);
    }
    if *asset != cfg(env).usdc {
        panic_with_error!(env, Error::WrongCurrency);
    }
    if t.paid.is_some() {
        receiver
    } else if env.ledger().timestamp() >= t.created + ESCROW_REFUND_AFTER {
        seller
    } else {
        panic_with_error!(env, Error::IntentNotExpired)
    }
}

fn register_terms(env: &Env, k: &Key, provider: Symbol, payee_hash: BytesN<32>, currency: Symbol, fiat_due: i128) {
    if env.storage().persistent().has(k) {
        panic_with_error!(env, Error::EscrowExists);
    }
    if fiat_due <= 0 {
        panic_with_error!(env, Error::BadAmount);
    }
    let spec: ProviderSpec = load(env, &Key::Provider(provider));
    save(env, k, &EscrowTerms { spec, payee_hash, currency, fiat_due, created: env.ledger().timestamp(), paid: None });
}

fn tw_platform(env: &Env) -> Address {
    env.storage().instance().get(&Key::TwPlatform).unwrap_or_else(|| panic_with_error!(env, Error::NotFound))
}

/// Checks a claim against an open order. `min_paid`: the least the payment may be. The buyer
/// generated the claim for this order: copying it from the mempool into another one fails here.
fn check_order(env: &Env, intent_id: u64, i: &Intent, ps: &Vec<Proof>, min_paid: i128) -> (Bytes, i128) {
    // a disputed intent stays provable: a late proof settles the dispute (no slash: the
    // panel never ruled)
    if !i.disputed && env.ledger().timestamp() > i.expires {
        panic_with_error!(env, Error::IntentExpired);
    }
    let o: Offer = load(env, &Key::Offer(i.offer_id));
    let mut idb = [0u8; 20];
    let n = proof::write_u64(intent_id, &mut idb);
    let ok = check_payment(env, ps, &o.spec, &idb[..n], &o.payee_hash, &o.currency, min_paid, i.created);
    let guard: Option<RailGuard> = env.storage().persistent().get(&Key::RailGuard(o.provider.clone()));
    if guard.is_some_and(|g| g.canary == Some(i.offer_id)) {
        save(env, &Key::RailHalted(o.provider.clone()), &true);
        RailHalt { provider: o.provider, intent_id }.publish(env);
    }
    ok
}

/// Keeps what a reversal of this payment would have to match.
fn save_receipt(env: &Env, intent_id: u64, i: &Intent, payment_id: &Bytes) {
    let o: Offer = load(env, &Key::Offer(i.offer_id));
    let r = Receipt { seller: o.seller, buyer: i.recipient.clone(), amount: i.amount, provider: o.provider, payee_hash: o.payee_hash, payment_id: payment_id.clone(), at: env.ledger().timestamp() };
    save(env, &Key::Receipt(intent_id), &r);
}

#[contractimpl]
impl Ramp {
    pub fn __constructor(
        env: Env,
        admin: Address,
        usdc: Address,
        oracle: Address,
        band_bps: u32,
        intent_ttl: u64,
        beacon_key: BytesN<192>,
    ) {
        let c = Config {
            admin: admin.clone(),
            usdc,
            oracle,
            band_bps,
            intent_ttl,
            arbiters: Vec::from_array(&env, [admin.clone()]),
            arbiter_k: 1,
            bond_bps: 500,
            fee_bps: 25,
            fee_to: admin,
            base_limit: 100 * USDC_UNIT,
            max_limit: 1_000 * USDC_UNIT,
            juror_stake: 10 * USDC_UNIT,
        };
        env.storage().instance().set(&Key::Beacon, &beacon_key);
        env.storage().instance().set(&Key::Config, &c);
    }

    // ---- admin: only registry data, never funds ----

    pub fn set_provider(env: Env, name: Symbol, spec: ProviderSpec) {
        cfg(&env).admin.require_auth();
        save(&env, &Key::Provider(name), &spec);
    }

    /// How much of a buyer's limit an order on this rail may use, in bps (100..=10_000), after
    /// Peach and HodlHodl, which rank payment methods by chargeback risk. Only lowers limits.
    pub fn set_rail_risk(env: Env, name: Symbol, limit_bps: u32) {
        cfg(&env).admin.require_auth();
        if !(100..=10_000).contains(&limit_bps) {
            panic_with_error!(&env, Error::BadAmount);
        }
        save(&env, &Key::RailRisk(name), &limit_bps);
    }

    /// Fee (capped at 1%), dispute panel, seller bond and buyer limits. Applies to intents
    /// and offers made afterwards (and to votes on open disputes).
    #[allow(clippy::too_many_arguments)]
    pub fn set_policy(env: Env, fee_bps: u32, fee_to: Address, arbiters: Vec<Address>, arbiter_k: u32, bond_bps: u32, base_limit: i128, max_limit: i128) {
        let mut c = cfg(&env);
        c.admin.require_auth();
        if fee_bps > MAX_FEE_BPS {
            panic_with_error!(&env, Error::FeeTooHigh);
        }
        if base_limit <= 0 || max_limit < base_limit || arbiter_k == 0 || arbiter_k > PANEL_SIZE || arbiters.is_empty() || bond_bps > 10_000 {
            panic_with_error!(&env, Error::BadAmount);
        }
        c.fee_bps = fee_bps;
        c.fee_to = fee_to;
        c.arbiters = arbiters;
        c.arbiter_k = arbiter_k;
        c.bond_bps = bond_bps;
        c.base_limit = base_limit;
        c.max_limit = max_limit;
        env.storage().instance().set(&Key::Config, &c);
    }

    /// Stake needed to join the juror pool (0 closes it to new members).
    pub fn set_jury(env: Env, juror_stake: i128) {
        let mut c = cfg(&env);
        c.admin.require_auth();
        if juror_stake < 0 {
            panic_with_error!(&env, Error::BadAmount);
        }
        c.juror_stake = juror_stake;
        env.storage().instance().set(&Key::Config, &c);
    }

    /// Extra price sources checked before any price is used: for a fiat currency, against its
    /// primary Reflector feed; for `USDC`, against 1.00 USD (the peg every price assumes). None
    /// removes them, and with none set prices work exactly as in v1.4.
    pub fn set_guard(env: Env, key: Symbol, guard: Option<Guard>) {
        cfg(&env).admin.require_auth();
        let k = Key::Guard(key);
        let Some(g) = guard else {
            return env.storage().persistent().remove(&k);
        };
        let n = g.sources.len();
        // ponytail: quorum may still exceed what a USDC guard can reach (it has no primary
        // feed); that only pauses new orders until the admin fixes it
        if n == 0 || n > MAX_SOURCES || g.quorum == 0 || g.quorum > n + 1 || g.max_div_bps == 0 || g.max_div_bps > 10_000 {
            panic_with_error!(&env, Error::BadAmount);
        }
        save(&env, &k, &g);
    }

    /// Hands the admin role over. Both sign, so a typo cannot lose it: this is how the role moves
    /// to a multisig account.
    pub fn set_admin(env: Env, new: Address) {
        let mut c = cfg(&env);
        c.admin.require_auth();
        if new != c.admin {
            new.require_auth();
        }
        c.admin = new;
        env.storage().instance().set(&Key::Config, &c);
    }

    /// A rail's hourly cap on new orders and its canary offer. Neither can hold up an order that
    /// is already open: a buyer with a valid proof is still paid.
    pub fn set_rail_guard(env: Env, name: Symbol, hourly_cap: i128, canary: Option<u64>) {
        cfg(&env).admin.require_auth();
        if hourly_cap < 0 {
            panic_with_error!(&env, Error::BadAmount);
        }
        if let Some(id) = canary {
            if load::<Offer>(&env, &Key::Offer(id)).provider != name {
                panic_with_error!(&env, Error::WrongProvider);
            }
        }
        save(&env, &Key::RailGuard(name), &RailGuard { hourly_cap, canary });
    }

    /// Reopens a rail its canary halted.
    pub fn resume_rail(env: Env, name: Symbol) {
        cfg(&env).admin.require_auth();
        env.storage().persistent().remove(&Key::RailHalted(name));
    }

    pub fn rail_guard(env: Env, name: Symbol) -> Option<RailGuard> {
        env.storage().persistent().get(&Key::RailGuard(name))
    }

    pub fn rail_halted(env: Env, name: Symbol) -> bool {
        env.storage().persistent().has(&Key::RailHalted(name))
    }

    pub fn set_band(env: Env, band_bps: u32, intent_ttl: u64) {
        let mut c = cfg(&env);
        c.admin.require_auth();
        c.band_bps = band_bps;
        c.intent_ttl = intent_ttl;
        env.storage().instance().set(&Key::Config, &c);
    }

    // ---- sellers ----

    /// Locks `amount` USDC for sale plus a bond of `bond_bps` of it (half that for a seller
    /// with TRUSTED_FILLS sales and no lost dispute). With `terms.premium_bps` the price
    /// floats at the oracle rate plus the premium and `price_e7` is ignored.
    #[allow(clippy::too_many_arguments)]
    pub fn create_offer(
        env: Env,
        seller: Address,
        amount: i128,
        currency: Symbol,
        price_e7: i128,
        provider: Symbol,
        payee_hash: BytesN<32>,
        payee_box: Bytes,
        terms: Terms,
    ) -> u64 {
        seller.require_auth();
        if amount <= 0 || (terms.premium_bps.is_none() && price_e7 <= 0) || terms.min_order < 0 || terms.max_order < 0 || (terms.max_order > 0 && terms.max_order < terms.min_order) {
            panic_with_error!(&env, Error::BadAmount);
        }
        let spec: ProviderSpec = env
            .storage()
            .persistent()
            .get(&Key::Provider(provider.clone()))
            .unwrap_or_else(|| panic_with_error!(&env, Error::UnknownProvider));
        if payee_box.len() as usize > proof::MAX_FIELD {
            panic_with_error!(&env, Error::FieldTooLarge);
        }
        let c = cfg(&env);
        let price_e7 = match terms.premium_bps {
            Some(p) => float_price(&env, &c, &currency, p),
            None => {
                check_band(&env, &c, &currency, price_e7);
                price_e7
            }
        };
        let rep: Reputation = env.storage().persistent().get(&Key::Rep(seller.clone())).unwrap_or_default();
        let bond_bps = if rep.fills >= TRUSTED_FILLS && rep.lost == 0 { c.bond_bps / 2 } else { c.bond_bps };
        let bond = amount * bond_bps as i128 / 10_000;
        token::Client::new(&env, &c.usdc).transfer(&seller, &env.current_contract_address(), &(amount + bond));
        let id = next_id(&env, Key::NextOffer);
        let offer = Offer {
            seller: seller.clone(),
            currency: currency.clone(),
            price_e7,
            provider,
            spec,
            payee_hash,
            payee_box,
            available: amount,
            locked: 0,
            bond,
            min_order: terms.min_order,
            max_order: terms.max_order,
            gate: terms.gate,
            premium_bps: terms.premium_bps,
            paused: false,
            expires: 0,
            sold: 0,
            closed: false,
        };
        save(&env, &Key::Offer(id), &offer);
        OfferCreated { offer_id: id, seller, currency, price_e7, amount }.publish(&env);
        id
    }

    /// Switches the offer to a fixed price.
    pub fn set_price(env: Env, offer_id: u64, price_e7: i128) {
        let mut o: Offer = load(&env, &Key::Offer(offer_id));
        o.seller.require_auth();
        check_band(&env, &cfg(&env), &o.currency, price_e7);
        o.price_e7 = price_e7;
        o.premium_bps = None;
        save(&env, &Key::Offer(offer_id), &o);
    }

    /// Switches the offer to float at the oracle rate plus `premium_bps`.
    pub fn set_premium(env: Env, offer_id: u64, premium_bps: i32) {
        let mut o: Offer = load(&env, &Key::Offer(offer_id));
        o.seller.require_auth();
        o.price_e7 = float_price(&env, &cfg(&env), &o.currency, premium_bps);
        o.premium_bps = Some(premium_bps);
        save(&env, &Key::Offer(offer_id), &o);
    }

    /// Lets someone else keep this offer's price current (as Peer's rate managers do), never below
    /// the seller's floor. None takes it back.
    pub fn set_manager(env: Env, offer_id: u64, manager: Option<Manager>) {
        let o: Offer = load(&env, &Key::Offer(offer_id));
        o.seller.require_auth();
        let k = Key::Manager(offer_id);
        match manager {
            Some(m) => save(&env, &k, &m),
            None => env.storage().persistent().remove(&k),
        }
    }

    pub fn manager(env: Env, offer_id: u64) -> Option<Manager> {
        env.storage().persistent().get(&Key::Manager(offer_id))
    }

    /// `set_premium` for the offer's manager.
    pub fn manage_premium(env: Env, offer_id: u64, premium_bps: i32) {
        let m: Manager = load(&env, &Key::Manager(offer_id));
        m.who.require_auth();
        if premium_bps < m.min_premium_bps {
            panic_with_error!(&env, Error::PriceOutOfBand);
        }
        let mut o: Offer = load(&env, &Key::Offer(offer_id));
        o.price_e7 = float_price(&env, &cfg(&env), &o.currency, premium_bps);
        o.premium_bps = Some(premium_bps);
        save(&env, &Key::Offer(offer_id), &o);
    }

    /// Stops (or resumes) new orders on an offer while the seller is away.
    pub fn set_paused(env: Env, offer_id: u64, paused: bool) {
        let mut o: Offer = load(&env, &Key::Offer(offer_id));
        o.seller.require_auth();
        o.paused = paused;
        save(&env, &Key::Offer(offer_id), &o);
    }

    /// Takes back USDC that no open intent is holding.
    pub fn withdraw(env: Env, offer_id: u64, amount: i128) {
        let mut o: Offer = load(&env, &Key::Offer(offer_id));
        o.seller.require_auth();
        if amount <= 0 || amount > o.available {
            panic_with_error!(&env, Error::BadAmount);
        }
        o.available -= amount;
        save(&env, &Key::Offer(offer_id), &o);
        token::Client::new(&env, &cfg(&env).usdc).transfer(&env.current_contract_address(), &o.seller, &amount);
    }

    /// Returns everything, bond included, to the seller. Only once no intent holds any of it.
    /// The seller may close any time; after an offer's `expires` (a remittance nobody bought),
    /// anyone may, so the refund does not depend on the sender coming back.
    pub fn close_offer(env: Env, offer_id: u64) {
        let mut o: Offer = load(&env, &Key::Offer(offer_id));
        if o.expires == 0 || env.ledger().timestamp() <= o.expires {
            o.seller.require_auth();
        }
        if o.locked > 0 {
            panic_with_error!(&env, Error::OfferBusy);
        }
        let all = o.available + o.bond;
        o.available = 0;
        o.bond = 0;
        o.closed = true;
        save(&env, &Key::Offer(offer_id), &o);
        if all > 0 {
            token::Client::new(&env, &cfg(&env).usdc).transfer(&env.current_contract_address(), &o.seller, &all);
        }
    }

    // ---- buyers ----

    /// Reserves `amount` USDC of an offer for `recipient`. `caller` signs: the buyer
    /// in the web app, or the anchor server for a SEP-24 deposit. With `onward`, the USDC
    /// becomes a cash-out offer in the recipient's name instead of landing in their wallet.
    pub fn signal_intent(env: Env, caller: Address, recipient: Address, offer_id: u64, amount: i128, sep24_ref: Option<BytesN<32>>, onward: Option<Onward>) -> u64 {
        caller.require_auth();
        let mut o: Offer = load(&env, &Key::Offer(offer_id));
        let now = env.ledger().timestamp();
        if o.paused || o.closed || (o.expires != 0 && now > o.expires) {
            panic_with_error!(&env, Error::Paused);
        }
        if let Some(g) = &o.gate {
            if *g != caller {
                g.require_auth();
            }
        }
        // limits and strikes belong to the recipient, so a stranger cannot spend theirs:
        // the recipient signs too, unless the offer's gate (the anchor, after SEP-10) calls
        if caller != recipient && o.gate.as_ref() != Some(&caller) {
            recipient.require_auth();
        }
        if amount <= 0 {
            panic_with_error!(&env, Error::BadAmount);
        }
        if amount < o.min_order || (o.max_order > 0 && amount > o.max_order) {
            panic_with_error!(&env, Error::OrderSize);
        }
        if amount > o.available {
            panic_with_error!(&env, Error::InsufficientLiquidity);
        }
        let c = cfg(&env);
        if amount > rail_limit(&env, &c, &recipient, &o.provider) {
            panic_with_error!(&env, Error::OverLimit);
        }
        rail_admits(&env, &o.provider, amount);
        let br: Reputation = env.storage().persistent().get(&Key::Buyer(recipient.clone())).unwrap_or_default();
        if br.lost > 0 {
            panic_with_error!(&env, Error::Reversed);
        }
        if br.strikes >= MAX_STRIKES && now < br.strike_at + STRIKE_WINDOW {
            panic_with_error!(&env, Error::Cooldown);
        }
        // re-check at the moment the buyer commits: a stale price cannot be sold
        let price = price_of(&env, &c, &o);
        check_band(&env, &c, &o.currency, price);
        if let Some(w) = &onward {
            // fail now, not at release: the rail must exist and the currency must be priced
            if !env.storage().persistent().has(&Key::Provider(w.provider.clone())) {
                panic_with_error!(&env, Error::UnknownProvider);
            }
            if w.payee_box.len() as usize > proof::MAX_FIELD {
                panic_with_error!(&env, Error::FieldTooLarge);
            }
            fair_price_e7(&env, &c, &w.currency);
        }
        let due = fiat_due(amount, price, o.spec.fiat_decimals);
        o.available -= amount;
        o.locked += amount;
        save(&env, &Key::Offer(offer_id), &o);

        let id = next_id(&env, Key::NextIntent);
        if let Some(r) = &sep24_ref {
            if env.storage().persistent().has(&Key::Ref(caller.clone(), r.clone())) {
                panic_with_error!(&env, Error::RefAlreadyUsed);
            }
        }
        let open = Key::Open(caller.clone(), recipient.clone());
        if env.storage().persistent().has(&open) {
            panic_with_error!(&env, Error::RecipientBusy);
        }
        let fee = amount * c.fee_bps as i128 / 10_000;
        let intent = Intent { offer_id, caller, recipient: recipient.clone(), amount, fiat_due: due, created: now, expires: now + c.intent_ttl, sep24_ref, fee, disputed: false, onward: Vec::from_iter(&env, onward) };
        // reserving is free otherwise, so anyone could lock the seller's USDC for an hour at a
        // time; on offers that ask for it, the buyer puts up a small deposit while the order is open
        let bps: u32 = env.storage().persistent().get(&Key::BuyerDeposit(offer_id)).unwrap_or(0);
        if bps > 0 {
            // the recipient pays it: already signed unless the offer's gate called for them
            if intent.caller != recipient && o.gate.as_ref() == Some(&intent.caller) {
                recipient.require_auth();
            }
            let d = amount * bps as i128 / 10_000;
            token::Client::new(&env, &c.usdc).transfer(&recipient, &env.current_contract_address(), &d);
            save(&env, &Key::Deposit(id), &Deposit { by: recipient.clone(), amount: d });
        }
        save(&env, &Key::Intent(id), &intent);
        save(&env, &open, &id);
        set_ref(&env, &intent, id, RefState::Pending);
        count(&env, |t| t.orders += 1);
        IntentSignaled { intent_id: id, offer_id, recipient, amount, fiat_due: due }.publish(&env);
        id
    }

    /// The caller may cancel any time; anyone may cancel after expiry. A disputed intent
    /// waits for the arbiter, for up to DISPUTE_WINDOW past its expiry.
    pub fn cancel_intent(env: Env, intent_id: u64) {
        let i: Intent = load(&env, &Key::Intent(intent_id));
        if i.disputed && env.ledger().timestamp() <= i.expires + DISPUTE_WINDOW {
            panic_with_error!(&env, Error::Disputed);
        }
        // a ruled order ends by its ruling (execute_ruling), never by a timeout refund
        if env.storage().persistent().has(&Key::Ruling(intent_id)) {
            panic_with_error!(&env, Error::Ruled);
        }
        if !i.disputed && env.storage().persistent().has(&Key::Claimed(intent_id)) {
            panic_with_error!(&env, Error::Claimed);
        }
        let expired = env.ledger().timestamp() > i.expires;
        if !expired {
            i.caller.require_auth();
        }
        unwind(&env, intent_id, &i, expired);
    }

    /// The seller asks buyers of this offer for a refundable deposit of `bps` of each order (at
    /// most 10%), forfeited to the seller if the buyer lets the order expire or loses it to the
    /// panel. 0 turns it off for new orders; open orders keep the deposit they locked.
    pub fn set_buyer_deposit(env: Env, offer_id: u64, bps: u32) {
        let o: Offer = load(&env, &Key::Offer(offer_id));
        o.seller.require_auth();
        if bps > 1_000 {
            panic_with_error!(&env, Error::BadAmount);
        }
        if bps == 0 {
            env.storage().persistent().remove(&Key::BuyerDeposit(offer_id));
        } else {
            save(&env, &Key::BuyerDeposit(offer_id), &bps);
        }
    }

    /// Mediation before the panel rules: either side of a disputed order proposes that the buyer
    /// gets `buyer_bps` of it and the seller the rest. A new proposal replaces the old one.
    pub fn propose_split(env: Env, by: Address, intent_id: u64, buyer_bps: u32) {
        by.require_auth();
        let i: Intent = load(&env, &Key::Intent(intent_id));
        let o: Offer = load(&env, &Key::Offer(i.offer_id));
        split_party(&env, &by, &i, &o);
        if !i.disputed {
            panic_with_error!(&env, Error::NotDisputed);
        }
        if env.storage().persistent().has(&Key::Ruling(intent_id)) {
            panic_with_error!(&env, Error::Ruled);
        }
        if buyer_bps > 10_000 {
            panic_with_error!(&env, Error::BadAmount);
        }
        save(&env, &Key::Split(intent_id), &Split { by, buyer_bps });
    }

    /// The other side accepts the split: the buyer's share goes to the recipient, the rest back
    /// to the offer. No fee, no bond slashed, no strike and no limit change: nobody lost, and the
    /// drawn jurors are released without voting.
    pub fn accept_split(env: Env, by: Address, intent_id: u64) {
        by.require_auth();
        let i: Intent = load(&env, &Key::Intent(intent_id));
        let mut o: Offer = load(&env, &Key::Offer(i.offer_id));
        split_party(&env, &by, &i, &o);
        let sk = Key::Split(intent_id);
        let sp: Split = env.storage().persistent().get(&sk).unwrap_or_else(|| panic_with_error!(&env, Error::NoSplit));
        if sp.by == by {
            panic_with_error!(&env, Error::NoSplit);
        }
        if env.storage().persistent().has(&Key::Ruling(intent_id)) {
            panic_with_error!(&env, Error::Ruled);
        }
        let to_buyer = i.amount * sp.buyer_bps as i128 / 10_000;
        o.locked -= i.amount;
        o.available += i.amount - to_buyer;
        save(&env, &Key::Offer(i.offer_id), &o);
        if to_buyer > 0 {
            token::Client::new(&env, &cfg(&env).usdc).transfer(&env.current_contract_address(), &i.recipient, &to_buyer);
        }
        env.storage().persistent().remove(&sk);
        close(&env, intent_id, &i);
        set_ref(&env, &i, intent_id, if to_buyer > 0 { RefState::Completed } else { RefState::Cancelled });
    }

    /// The buyer names a contract to receive their USDC when this order settles (as in zkp2p v2's
    /// post-intent hooks): a swap, a savings vault, a bill payment. Not for remittances, whose
    /// USDC becomes a cash-out offer instead.
    pub fn set_hook(env: Env, intent_id: u64, hook: Address) {
        let i: Intent = load(&env, &Key::Intent(intent_id));
        i.recipient.require_auth();
        if !i.onward.is_empty() {
            panic_with_error!(&env, Error::BadAmount);
        }
        save(&env, &Key::Hook(intent_id), &hook);
    }

    /// The buyer has this order's USDC paid to `to` instead of their wallet: an M... muxed account
    /// or a W... muxed contract (CAP-67, CAP-84), such as an exchange deposit address and its tag.
    /// The SAC carries the id in its `transfer` event (`to_muxed_id`). What a hook does not pull
    /// goes there too. Not for remittances, whose USDC becomes a cash-out offer.
    pub fn set_payout(env: Env, intent_id: u64, to: MuxedAddress) {
        let i: Intent = load(&env, &Key::Intent(intent_id));
        i.recipient.require_auth();
        if !i.onward.is_empty() {
            panic_with_error!(&env, Error::BadAmount);
        }
        // kept as its strkey: plain data in storage, any client can read it, rebuilt to pay
        save(&env, &Key::Payout(intent_id), &to.to_strkey());
    }

    /// Where an open intent's USDC will go, as a strkey, if the buyer named a destination.
    pub fn payout(env: Env, intent_id: u64) -> Option<String> {
        env.storage().persistent().get(&Key::Payout(intent_id))
    }

    /// The deposit an open intent's buyer locked, if its offer asks for one.
    pub fn deposit(env: Env, intent_id: u64) -> Option<Deposit> {
        env.storage().persistent().get(&Key::Deposit(intent_id))
    }

    /// The seller opts an offer into optimistic settlement: a buyer who paid on a rail with no
    /// zkTLS provider yet says so, and unless the seller disputes within `window` seconds,
    /// anyone may release the USDC (UMA-style assertion; the panel decides a dispute).
    /// 0 turns it off for new claims.
    pub fn set_optimistic(env: Env, offer_id: u64, window: u64) {
        let o: Offer = load(&env, &Key::Offer(offer_id));
        o.seller.require_auth();
        let k = Key::Optimistic(offer_id);
        if window == 0 {
            env.storage().persistent().remove(&k);
            return;
        }
        if !(MIN_CLAIM_WINDOW..=MAX_CLAIM_WINDOW).contains(&window) {
            panic_with_error!(&env, Error::BadAmount);
        }
        save(&env, &k, &window);
    }

    /// The buyer (or their anchor) says the fiat was sent, on an optimistic offer, before the
    /// intent expires. From then on only `finalize` or the panel ends the intent.
    pub fn claim_paid(env: Env, by: Address, intent_id: u64) {
        by.require_auth();
        let mut i: Intent = load(&env, &Key::Intent(intent_id));
        if by != i.recipient && by != i.caller {
            panic_with_error!(&env, Error::NotParty);
        }
        let window: u64 = env.storage().persistent().get(&Key::Optimistic(i.offer_id)).unwrap_or_else(|| panic_with_error!(&env, Error::NotOptimistic));
        let now = env.ledger().timestamp();
        if now > i.expires {
            panic_with_error!(&env, Error::IntentExpired);
        }
        let ck = Key::Claimed(intent_id);
        if i.disputed || env.storage().persistent().has(&ck) {
            panic_with_error!(&env, Error::Claimed);
        }
        // the window is fixed when the claim is made: the seller cannot shorten it afterwards.
        // The intent now lives until the window ends, so the seller can still dispute (and a
        // proof can still settle) after the original expiry.
        i.expires = i.expires.max(now + window);
        save(&env, &Key::Intent(intent_id), &i);
        save(&env, &ck, &(now + window));
        PaymentClaimed { intent_id, by, until: now + window }.publish(&env);
    }

    /// Releases a claimed intent once its dispute window passed with no dispute. Anyone may call.
    pub fn finalize(env: Env, intent_id: u64) {
        let i: Intent = load(&env, &Key::Intent(intent_id));
        let until: u64 = env.storage().persistent().get(&Key::Claimed(intent_id)).unwrap_or_else(|| panic_with_error!(&env, Error::NotOptimistic));
        if i.disputed {
            panic_with_error!(&env, Error::Disputed);
        }
        if env.ledger().timestamp() < until {
            panic_with_error!(&env, Error::IntentNotExpired);
        }
        settle(&env, intent_id, &i, Bytes::from_slice(&env, b"optimistic"), false);
    }

    /// The seller confirms the fiat arrived without a proof (e.g. the payment app's proof
    /// service is down). Works on any open intent, disputed or not.
    pub fn seller_release(env: Env, intent_id: u64) {
        let i: Intent = load(&env, &Key::Intent(intent_id));
        let o: Offer = load(&env, &Key::Offer(i.offer_id));
        o.seller.require_auth();
        // once the panel has ruled, the order ends by that ruling: releasing by hand would skip
        // the bond slash and the lost-dispute record
        if env.storage().persistent().has(&Key::Ruling(intent_id)) {
            panic_with_error!(&env, Error::Ruled);
        }
        settle(&env, intent_id, &i, Bytes::from_slice(&env, b"seller"), false);
    }

    /// The buyer (or the anchor acting for them) says they paid but cannot prove it, or the
    /// seller says the payment is wrong. Freezes the intent past its expiry for the arbiter.
    pub fn dispute(env: Env, by: Address, intent_id: u64) {
        by.require_auth();
        let mut i: Intent = load(&env, &Key::Intent(intent_id));
        let o: Offer = load(&env, &Key::Offer(i.offer_id));
        party(&env, &by, &i, &o);
        if env.ledger().timestamp() > i.expires {
            panic_with_error!(&env, Error::IntentExpired);
        }
        if i.disputed {
            panic_with_error!(&env, Error::Disputed);
        }
        i.disputed = true;
        save(&env, &Key::Intent(intent_id), &i);
        call_panel(&env, &cfg(&env), intent_id, &i, &o, &Vec::new(&env));
        count(&env, |t| t.disputes += 1);
        set_ref(&env, &i, intent_id, RefState::Pending);
        IntentDisputed { intent_id, by }.publish(&env);
    }

    /// Seats a waiting panel with the beacon's signature (uncompressed G1) for its round. Anyone may
    /// call: jurors and weights were fixed by the dispute and the round has one signature, so
    /// every caller gets the same panel. Drawn in proportion to stake, so capturing a panel costs
    /// real money, not just accounts.
    pub fn draw_jurors(env: Env, intent_id: u64, signature: BytesN<96>) {
        let dk = Key::Draw(intent_id);
        let mut d: Draw = load(&env, &dk);
        let key: BytesN<192> = env.storage().instance().get(&Key::Beacon).unwrap();
        if !beacon::verify(&env, &key, d.round, &signature) {
            panic_with_error!(&env, Error::BadBeacon);
        }
        let mut panel = Vec::new(&env);
        while panel.len() < PANEL_SIZE {
            // the order and the seat are hashed in, so orders that share a round draw separately
            let mut seed = Bytes::from(signature.clone());
            seed.extend_from_array(&intent_id.to_be_bytes());
            seed.push_back(panel.len() as u8);
            let h = env.crypto().sha256(&seed).to_array();
            let total: u64 = d.weights.iter().sum();
            // 128 bits over a 64-bit total: the modulo bias is nil
            let mut r = (u128::from_be_bytes(h[..16].try_into().unwrap()) % total as u128) as u64;
            let mut k = 0u32;
            while r >= d.weights.get_unchecked(k) {
                r -= d.weights.get_unchecked(k);
                k += 1;
            }
            panel.push_back(d.jurors.get_unchecked(k));
            d.jurors.remove(k);
            d.weights.remove(k);
        }
        free_jurors(&env, &d.jurors);
        env.storage().persistent().remove(&dk);
        save(&env, &Key::Panel(intent_id), &panel);
        JurorsDrawn { intent_id, panel }.publish(&env);
    }

    /// The beacon went silent for a day: the standing arbiters sit, so a dispute never hangs on it.
    pub fn draw_fallback(env: Env, intent_id: u64) {
        let dk = Key::Draw(intent_id);
        let d: Draw = load(&env, &dk);
        if env.ledger().timestamp() <= beacon::published_at(d.round) + DRAW_FALLBACK {
            panic_with_error!(&env, Error::DrawNotOpen);
        }
        let i: Intent = load(&env, &Key::Intent(intent_id));
        let o: Offer = load(&env, &Key::Offer(i.offer_id));
        let first: Vec<Address> = env.storage().persistent().get(&Key::FirstPanel(intent_id)).unwrap_or(Vec::new(&env));
        let mut panel = Vec::new(&env);
        add_arbiters(&cfg(&env), &mut panel, &i, &o, &first);
        if panel.is_empty() {
            panic_with_error!(&env, Error::NoPanel);
        }
        free_jurors(&env, &d.jurors);
        env.storage().persistent().remove(&dk);
        save(&env, &Key::Panel(intent_id), &panel);
        JurorsDrawn { intent_id, panel }.publish(&env);
    }

    /// The draw a disputed order waits for, if any.
    pub fn pending_draw(env: Env, intent_id: u64) -> Option<Draw> {
        env.storage().persistent().get(&Key::Draw(intent_id))
    }

    /// A party attaches a short note to an open intent for the panel: what happened, a
    /// bank reference, or the sha256 of a screenshot they can show. Public, so keep it free
    /// of personal data.
    pub fn add_evidence(env: Env, by: Address, intent_id: u64, note: Bytes) {
        by.require_auth();
        let i: Intent = load(&env, &Key::Intent(intent_id));
        let o: Offer = load(&env, &Key::Offer(i.offer_id));
        party(&env, &by, &i, &o);
        let key = Key::Evidence(intent_id);
        let mut list: Vec<Evidence> = env.storage().persistent().get(&key).unwrap_or(Vec::new(&env));
        // each side gets half the slots, so one side cannot fill the list and silence the other
        let seller_side = by == o.seller;
        let mine = list.iter().filter(|e| (e.by == o.seller) == seller_side).count() as u32;
        if note.is_empty() || note.len() > MAX_NOTE || mine >= MAX_EVIDENCE / 2 {
            panic_with_error!(&env, Error::FieldTooLarge);
        }
        list.push_back(Evidence { by: by.clone(), note, at: env.ledger().timestamp() });
        save(&env, &key, &list);
        EvidenceAdded { intent_id, by }.publish(&env);
    }

    /// The commitment a juror posts for a vote: sha256(juror address XDR || intent id (u64 BE) ||
    /// vote byte || salt). It names the juror, so nobody can copy another juror's commitment and
    /// reveal it as their own once that juror's reveal makes the salt public.
    pub fn vote_commitment(env: Env, arbiter: Address, intent_id: u64, to_buyer: bool, salt: BytesN<32>) -> BytesN<32> {
        commitment(&env, &arbiter, intent_id, to_buyer, &salt)
    }

    /// Commit-reveal, step 1: a panel member seals a vote. Votes stay hidden until every member
    /// has committed or COMMIT_WINDOW has passed since the first commitment, so no juror can wait
    /// to see which way the panel leans and follow it to keep their stake.
    pub fn commit_vote(env: Env, arbiter: Address, intent_id: u64, commitment: BytesN<32>) {
        arbiter.require_auth();
        let panel = juror_check(&env, &arbiter, intent_id);
        let key = Key::Commits(intent_id);
        let mut m: Map<Address, BytesN<32>> = env.storage().persistent().get(&key).unwrap_or(Map::new(&env));
        if m.contains_key(arbiter.clone()) {
            panic_with_error!(&env, Error::AlreadyVoted);
        }
        if reveal_open(&env, intent_id, &panel, &m) {
            panic_with_error!(&env, Error::RevealOpen);
        }
        m.set(arbiter, commitment);
        save(&env, &key, &m);
        if !env.storage().persistent().has(&Key::CommitAt(intent_id)) {
            save(&env, &Key::CommitAt(intent_id), &env.ledger().timestamp());
        }
    }

    /// Commit-reveal, step 2: once reveals are open, the juror shows the vote and salt. When
    /// `arbiter_k` revealed votes agree, it executes: to the buyer (plus 10% of the amount from
    /// the seller's bond), or back to the seller.
    pub fn reveal_vote(env: Env, arbiter: Address, intent_id: u64, to_buyer: bool, salt: BytesN<32>) {
        arbiter.require_auth();
        let panel = juror_check(&env, &arbiter, intent_id);
        let m: Map<Address, BytesN<32>> = env.storage().persistent().get(&Key::Commits(intent_id)).unwrap_or(Map::new(&env));
        if !reveal_open(&env, intent_id, &panel, &m) {
            panic_with_error!(&env, Error::RevealNotOpen);
        }
        if m.get(arbiter.clone()) != Some(commitment(&env, &arbiter, intent_id, to_buyer, &salt)) {
            panic_with_error!(&env, Error::BadReveal);
        }
        let c = cfg(&env);
        let i: Intent = load(&env, &Key::Intent(intent_id));
        // never fewer than a majority of the drawn panel, whatever arbiter_k says
        let k = c.arbiter_k.min(panel.len()).max(panel.len() / 2 + 1);
        let key = Key::Votes(intent_id);
        let mut v: Votes = env.storage().persistent().get(&key).unwrap_or(Votes { buyer: Vec::new(&env), seller: Vec::new(&env) });
        if v.buyer.contains(&arbiter) || v.seller.contains(&arbiter) {
            panic_with_error!(&env, Error::AlreadyVoted);
        }
        if to_buyer { v.buyer.push_back(arbiter.clone()) } else { v.seller.push_back(arbiter.clone()) }
        save(&env, &key, &v);
        VoteCast { intent_id, arbiter, to_buyer }.publish(&env);
        let decided = if v.buyer.len() >= k { true } else if v.seller.len() >= k { false } else { return };
        // a large order's first ruling waits out the appeal window; an appeal round's is final
        if i.amount >= APPEAL_MIN && !env.storage().persistent().has(&Key::Ruling(intent_id)) {
            let now = env.ledger().timestamp();
            save(&env, &Key::Ruling(intent_id), &Ruling { to_buyer: decided, at: now, appellant: None, appeal_bond: 0 });
            Ruled { intent_id, to_buyer: decided, final_at: now + APPEAL_WINDOW }.publish(&env);
            return;
        }
        execute(&env, intent_id, &i, decided);
    }

    /// The losing side of a ruling on a large order appeals once, within APPEAL_WINDOW, by
    /// posting APPEAL_BOND_BPS of the order. A new panel that shares no juror with the first
    /// one rules again, and that ruling is final.
    pub fn appeal(env: Env, by: Address, intent_id: u64) {
        by.require_auth();
        let i: Intent = load(&env, &Key::Intent(intent_id));
        let o: Offer = load(&env, &Key::Offer(i.offer_id));
        let rk = Key::Ruling(intent_id);
        let mut r: Ruling = env.storage().persistent().get(&rk).unwrap_or_else(|| panic_with_error!(&env, Error::NotDisputed));
        let loser = if r.to_buyer { by == o.seller } else { by == i.recipient || by == i.caller };
        if !loser {
            panic_with_error!(&env, Error::NotParty);
        }
        if r.appellant.is_some() || env.ledger().timestamp() > r.at + APPEAL_WINDOW {
            panic_with_error!(&env, Error::AppealClosed);
        }
        let c = cfg(&env);
        let first: Vec<Address> = load(&env, &Key::Panel(intent_id));
        let seats = call_panel(&env, &c, intent_id, &i, &o, &first);
        // an appeal is heard by at least as many jurors as the ruling it overturns
        if seats == 0 || seats < first.len() {
            panic_with_error!(&env, Error::NoPanel);
        }
        let bond = i.amount * APPEAL_BOND_BPS / 10_000;
        token::Client::new(&env, &c.usdc).transfer(&by, &env.current_contract_address(), &bond);
        let votes: Votes = load(&env, &Key::Votes(intent_id));
        save(&env, &Key::FirstVotes(intent_id), &votes);
        save(&env, &Key::FirstPanel(intent_id), &first);
        env.storage().persistent().remove(&Key::Votes(intent_id));
        env.storage().persistent().remove(&Key::Commits(intent_id));
        env.storage().persistent().remove(&Key::CommitAt(intent_id));
        r.appellant = Some(by.clone());
        r.appeal_bond = bond;
        save(&env, &rk, &r);
        Appealed { intent_id, by, bond }.publish(&env);
    }

    /// Anyone executes a ruling once its appeal window passed unappealed, or, if the appeal
    /// panel never reaches a majority, the first ruling once DISPUTE_WINDOW past expiry ends.
    pub fn execute_ruling(env: Env, intent_id: u64) {
        let i: Intent = load(&env, &Key::Intent(intent_id));
        let r: Ruling = env.storage().persistent().get(&Key::Ruling(intent_id)).unwrap_or_else(|| panic_with_error!(&env, Error::NotDisputed));
        let now = env.ledger().timestamp();
        let due = match r.appellant {
            None => now > r.at + APPEAL_WINDOW,
            Some(_) => now > i.expires.max(r.at) + DISPUTE_WINDOW,
        };
        if !due {
            panic_with_error!(&env, Error::Ruled);
        }
        execute(&env, intent_id, &i, r.to_buyer);
    }

    // ---- juror pool ----

    /// Stakes USDC to sit on dispute panels. Sellers who lost a dispute cannot join.
    pub fn join_panel(env: Env, who: Address, stake: i128) {
        who.require_auth();
        let c = cfg(&env);
        if c.juror_stake == 0 || stake < c.juror_stake {
            panic_with_error!(&env, Error::StakeTooLow);
        }
        let rep: Reputation = env.storage().persistent().get(&Key::Rep(who.clone())).unwrap_or_default();
        if rep.lost > 0 {
            panic_with_error!(&env, Error::NotArbiter);
        }
        let jk = Key::Juror(who.clone());
        if env.storage().persistent().has(&jk) {
            panic_with_error!(&env, Error::JurorBusy);
        }
        let mut pool: Vec<Address> = env.storage().persistent().get(&Key::Pool).unwrap_or(Vec::new(&env));
        token::Client::new(&env, &c.usdc).transfer(&who, &env.current_contract_address(), &stake);
        if pool.len() >= MAX_POOL {
            // A full pool is not closed: a higher stake replaces the lowest-staked juror with no
            // open case (refunded). Filling every seat with cheap accounts cannot lock honest
            // jurors out; holding the pool costs more than anyone willing to outbid.
            let mut low: Option<(u32, Address, Juror)> = None;
            for (k, a) in pool.iter().enumerate() {
                let j: Juror = load(&env, &Key::Juror(a.clone()));
                if j.cases == 0 && low.as_ref().map_or(true, |l| j.stake < l.2.stake) {
                    low = Some((k as u32, a, j));
                }
            }
            match low {
                // 10% above the seat's stake, and the new stake is locked for JUROR_WARMUP
                // (see leave_panel), so evicting jurors cannot be repeated for free
                Some((k, a, j)) if stake >= j.stake + j.stake / 10 => {
                    pool.remove(k);
                    env.storage().persistent().remove(&Key::Juror(a.clone()));
                    token::Client::new(&env, &c.usdc).transfer(&env.current_contract_address(), &a, &j.stake);
                }
                _ => panic_with_error!(&env, Error::PoolFull),
            }
        }
        save(&env, &jk, &Juror { stake, cases: 0, since: env.ledger().timestamp() });
        pool.push_back(who);
        save(&env, &Key::Pool, &pool);
    }

    /// Takes the stake back, once the juror sits on no open dispute and has been in the pool for
    /// JUROR_WARMUP.
    pub fn leave_panel(env: Env, who: Address) {
        who.require_auth();
        let jk = Key::Juror(who.clone());
        let j: Juror = load(&env, &jk);
        if j.cases > 0 || env.ledger().timestamp() < j.since + JUROR_WARMUP {
            panic_with_error!(&env, Error::JurorBusy);
        }
        env.storage().persistent().remove(&jk);
        let mut pool: Vec<Address> = env.storage().persistent().get(&Key::Pool).unwrap_or(Vec::new(&env));
        if let Some(k) = pool.first_index_of(&who) {
            pool.remove(k);
        }
        save(&env, &Key::Pool, &pool);
        token::Client::new(&env, &cfg(&env).usdc).transfer(&env.current_contract_address(), &who, &j.stake);
    }

    /// Releases the intent's USDC to its recipient against a valid payment claim.
    /// Anyone may submit (a relayer can pay the fee); the claim is bound to this intent.
    pub fn fulfill(env: Env, intent_id: u64, p: Proof) {
        Self::fulfill_multi(env.clone(), intent_id, Vec::from_array(&env, [p]));
    }

    /// `fulfill` for a rail that needs several attestors, each with its own signed copy of the
    /// same claim (see `verify_claims`).
    pub fn fulfill_multi(env: Env, intent_id: u64, ps: Vec<Proof>) {
        let i: Intent = load(&env, &Key::Intent(intent_id));
        let (pid, _) = check_order(&env, intent_id, &i, &ps, i.fiat_due);
        save_receipt(&env, intent_id, &i, &pid);
        settle(&env, intent_id, &i, pid, true);
    }

    /// The buyer paid less than the order asks (a typo, a bank's fee): releases the share they did
    /// pay for and returns the rest to the offer. At least half must be paid, so a cent cannot buy
    /// a buyer out of the strike and the lost deposit of an order they let go. The order's caller
    /// signs, because it ends the order: nobody else may cut it short. It does not raise the
    /// buyer's limit.
    pub fn fulfill_partial(env: Env, intent_id: u64, p: Proof) {
        let mut i: Intent = load(&env, &Key::Intent(intent_id));
        i.caller.require_auth();
        let (pid, paid) = check_order(&env, intent_id, &i, &Vec::from_array(&env, [p]), (i.fiat_due + 1) / 2);
        let part = (i.amount * paid / i.fiat_due).min(i.amount);
        if part <= 0 {
            panic_with_error!(&env, Error::AmountTooLow);
        }
        let mut o: Offer = load(&env, &Key::Offer(i.offer_id));
        o.locked -= i.amount - part;
        o.available += i.amount - part;
        save(&env, &Key::Offer(i.offer_id), &o);
        i.fee = i.fee * part / i.amount;
        i.amount = part;
        i.fiat_due = i.fiat_due.min(paid);
        save_receipt(&env, intent_id, &i, &pid);
        settle(&env, intent_id, &i, pid, false);
    }

    /// Admin: how to read a rail's claim that a payment was reversed. It can only mark orders that
    /// this rail already settled; it releases nothing from escrow.
    pub fn set_reversal(env: Env, name: Symbol, spec: ProviderSpec) {
        cfg(&env).admin.require_auth();
        save(&env, &Key::ReversalSpec(name), &spec);
    }

    /// The payment that settled an order was clawed back afterwards (a chargeback). The claim is
    /// made like a payment claim, with `reversal:<order>` as its message, and must name the same
    /// payment. The buyer cannot open orders until they repay, and the insurance pool pays the
    /// seller up to what the seller's own sales put in, so a colluding pair gains nothing.
    pub fn prove_reversal(env: Env, intent_id: u64, p: Proof) {
        let rk = Key::Receipt(intent_id);
        let r: Receipt = load(&env, &rk);
        if env.ledger().timestamp() > r.at + REVERSAL_WINDOW {
            panic_with_error!(&env, Error::IntentExpired);
        }
        let spec: ProviderSpec = load(&env, &Key::ReversalSpec(r.provider.clone()));
        let p = verify_claims(&env, &Vec::from_array(&env, [p]), &spec.attestors, spec.threshold);
        let mut buf = [0u8; proof::MAX_FIELD];
        let ctx = copy(&env, &p.context, &mut buf);
        if Bytes::from_slice(&env, field(&env, ctx, b"providerHash")) != spec.provider_hash {
            panic_with_error!(&env, Error::WrongProvider);
        }
        let mut msg = [0u8; 29];
        msg[..9].copy_from_slice(b"reversal:");
        let mut idb = [0u8; 20];
        let n = proof::write_u64(intent_id, &mut idb);
        msg[9..9 + n].copy_from_slice(&idb[..n]);
        if field(&env, ctx, b"contextMessage") != &msg[..9 + n] || Bytes::from_slice(&env, param(&env, ctx, &spec.payment_id_key)) != r.payment_id {
            panic_with_error!(&env, Error::WrongIntent);
        }
        env.storage().persistent().remove(&rk);
        save(&env, &Key::Reversal(intent_id), &r);
        let bk = Key::Buyer(r.buyer.clone());
        let mut b: Reputation = env.storage().persistent().get(&bk).unwrap_or_default();
        b.lost += 1;
        save(&env, &bk, &b);
        let ck = Key::Covered(r.seller.clone());
        let covered: i128 = env.storage().persistent().get(&ck).unwrap_or(0);
        let pool: i128 = env.storage().instance().get(&Key::Insurance).unwrap_or(0);
        let paid = r.amount.min(pool).min(covered);
        if paid > 0 {
            save(&env, &ck, &(covered - paid));
            env.storage().instance().set(&Key::Insurance, &(pool - paid));
            token::Client::new(&env, &cfg(&env).usdc).transfer(&env.current_contract_address(), &r.seller, &paid);
            InsurancePaid { to: r.seller.clone(), amount: paid }.publish(&env);
        }
        ReversalProven { intent_id, seller: r.seller, buyer: r.buyer, paid }.publish(&env);
    }

    /// Makes the seller of a reversed order whole, which lets its buyer trade again.
    pub fn repay_reversal(env: Env, by: Address, intent_id: u64) {
        by.require_auth();
        let k = Key::Reversal(intent_id);
        let r: Receipt = load(&env, &k);
        env.storage().persistent().remove(&k);
        let bk = Key::Buyer(r.buyer.clone());
        let mut b: Reputation = load(&env, &bk);
        b.lost = b.lost.saturating_sub(1);
        save(&env, &bk, &b);
        token::Client::new(&env, &cfg(&env).usdc).transfer(&by, &r.seller, &r.amount);
        ReversalRepaid { intent_id, by, amount: r.amount }.publish(&env);
    }

    /// The seller registers the bank-transfer terms of a Trustless Work escrow they funded.
    /// Keyed by seller, so nobody else can claim the escrow first. The escrow's contract id is
    /// the claim's `contextMessage`: a proof made for one escrow, or for a Titian order, cannot
    /// release another.
    pub fn register_escrow(env: Env, seller: Address, escrow: Address, provider: Symbol, payee_hash: BytesN<32>, currency: Symbol, fiat_due: i128) {
        seller.require_auth();
        register_terms(&env, &Key::Escrow(seller, escrow), provider, payee_hash, currency, fiat_due);
    }

    /// Checks a bank-transfer claim against a registered escrow's terms, exactly as `fulfill`
    /// checks one against an order, and records it. Anyone may submit.
    pub fn prove_escrow(env: Env, seller: Address, escrow: Address, p: Proof) {
        let k = Key::Escrow(seller.clone(), escrow.clone());
        let mut t: EscrowTerms = load(&env, &k);
        if t.paid.is_some() {
            panic_with_error!(&env, Error::EscrowPaid);
        }
        let (pid, _) = check_payment(&env, &Vec::from_array(&env, [p]), &t.spec, escrow_context(&escrow, &seller, None, &mut [0u8; 134]), &t.payee_hash, &t.currency, t.fiat_due, t.created);
        t.paid = Some(pid.clone());
        save(&env, &k, &t);
        EscrowProven { escrow, seller, payment_id: pid }.publish(&env);
    }

    /// Admin: Trustless Work's platform address (their fee receiver), which escrows expect in
    /// `resolve_dispute`. A wrong value only makes resolution fail; it cannot move funds.
    pub fn set_tw_platform(env: Env, platform: Address) {
        cfg(&env).admin.require_auth();
        env.storage().instance().set(&Key::TwPlatform, &platform);
    }

    /// Settles a disputed Trustless Work escrow whose dispute resolver is this contract, by
    /// rule instead of by a key: with a valid payment proof everything goes to the escrow's
    /// receiver (the buyer); with none after ESCROW_REFUND_AFTER, back to the seller. Anyone
    /// may call. The seller must be the one the escrow names in its engagement id
    /// (`titian:<seller>`, fixed at deploy), so look-alike terms cannot collect the refund.
    pub fn resolve_escrow(env: Env, seller: Address, escrow: Address) {
        let t: EscrowTerms = load(&env, &Key::Escrow(seller.clone(), escrow.clone()));
        let tw = TwClient::new(&env, &escrow);
        let e = tw.get_escrow();
        let me = env.current_contract_address();
        if e.roles.dispute_resolver != me || !e.flags.disputed || e.flags.resolved {
            panic_with_error!(&env, Error::NotDisputed);
        }
        let to = escrow_goes_to(&env, &t, seller, e.roles.receiver, &e.engagement_id, &e.trustline.address);
        let amount = token::Client::new(&env, &cfg(&env).usdc).balance(&escrow);
        let mut d = Map::new(&env);
        d.set(to.clone(), amount);
        tw.resolve_dispute(&me, &tw_platform(&env), &d);
        EscrowResolved { escrow, to, amount }.publish(&env);
    }

    /// `register_escrow` for one milestone of a Trustless Work multi-release escrow: a large order
    /// paid in tranches, each with its own bank transfer and its own proof.
    #[allow(clippy::too_many_arguments)]
    pub fn register_milestone(env: Env, seller: Address, escrow: Address, index: u32, provider: Symbol, payee_hash: BytesN<32>, currency: Symbol, fiat_due: i128) {
        seller.require_auth();
        register_terms(&env, &Key::Milestone(seller, escrow, index), provider, payee_hash, currency, fiat_due);
    }

    /// Records the bank transfer that pays one milestone; the claim names `<escrow>:<seller>:<index>`.
    pub fn prove_milestone(env: Env, seller: Address, escrow: Address, index: u32, p: Proof) {
        let k = Key::Milestone(seller.clone(), escrow.clone(), index);
        let mut t: EscrowTerms = load(&env, &k);
        if t.paid.is_some() {
            panic_with_error!(&env, Error::EscrowPaid);
        }
        let (pid, _) = check_payment(&env, &Vec::from_array(&env, [p]), &t.spec, escrow_context(&escrow, &seller, Some(index), &mut [0u8; 134]), &t.payee_hash, &t.currency, t.fiat_due, t.created);
        t.paid = Some(pid.clone());
        save(&env, &k, &t);
        MilestoneProven { escrow, index, seller, payment_id: pid }.publish(&env);
    }

    /// `resolve_escrow` for one frozen milestone.
    pub fn resolve_milestone(env: Env, seller: Address, escrow: Address, index: u32) {
        let t: EscrowTerms = load(&env, &Key::Milestone(seller.clone(), escrow.clone(), index));
        let tw = TwMultiClient::new(&env, &escrow);
        let e = tw.get_escrow();
        let me = env.current_contract_address();
        let m = e.milestones.get(index).unwrap_or_else(|| panic_with_error!(&env, Error::NotFound));
        if e.roles.dispute_resolver != me || !m.flags.disputed || m.flags.resolved {
            panic_with_error!(&env, Error::NotDisputed);
        }
        let to = escrow_goes_to(&env, &t, seller, m.receiver, &e.engagement_id, &e.trustline.address);
        let mut d = Map::new(&env);
        d.set(to.clone(), m.amount);
        tw.resolve_milestone_dispute(&me, &index, &tw_platform(&env), &d);
        EscrowResolved { escrow, to, amount: m.amount }.publish(&env);
    }

    // ---- views ----

    pub fn insurance(env: Env) -> i128 {
        env.storage().instance().get(&Key::Insurance).unwrap_or(0)
    }
    pub fn ruling(env: Env, intent_id: u64) -> Option<Ruling> {
        env.storage().persistent().get(&Key::Ruling(intent_id))
    }
    pub fn claimed_until(env: Env, intent_id: u64) -> Option<u64> {
        env.storage().persistent().get(&Key::Claimed(intent_id))
    }
    pub fn optimistic_window(env: Env, offer_id: u64) -> Option<u64> {
        env.storage().persistent().get(&Key::Optimistic(offer_id))
    }

    pub fn config(env: Env) -> Config {
        cfg(&env)
    }
    pub fn provider(env: Env, name: Symbol) -> ProviderSpec {
        load(&env, &Key::Provider(name))
    }
    pub fn offer(env: Env, offer_id: u64) -> Offer {
        load(&env, &Key::Offer(offer_id))
    }
    pub fn offer_count(env: Env) -> u64 {
        env.storage().instance().get(&Key::NextOffer).unwrap_or(0)
    }
    pub fn intent(env: Env, intent_id: u64) -> Intent {
        load(&env, &Key::Intent(intent_id))
    }
    pub fn intent_count(env: Env) -> u64 {
        env.storage().instance().get(&Key::NextIntent).unwrap_or(0)
    }
    /// Most USDC `recipient` can reserve on the rail `provider` right now.
    pub fn rail_limit(env: Env, recipient: Address, provider: Symbol) -> i128 {
        rail_limit(&env, &cfg(&env), &recipient, &provider)
    }
    /// The payment a settled order was released for, while its reversal can still be proven.
    pub fn receipt(env: Env, intent_id: u64) -> Option<Receipt> {
        env.storage().persistent().get(&Key::Receipt(intent_id))
    }
    /// A settled order whose payment was proven reversed and is not repaid.
    pub fn reversal(env: Env, intent_id: u64) -> Option<Receipt> {
        env.storage().persistent().get(&Key::Reversal(intent_id))
    }
    pub fn milestone(env: Env, seller: Address, escrow: Address, index: u32) -> Option<EscrowTerms> {
        env.storage().persistent().get(&Key::Milestone(seller, escrow, index))
    }
    pub fn buyer_stats(env: Env, recipient: Address) -> Reputation {
        env.storage().persistent().get(&Key::Buyer(recipient)).unwrap_or_default()
    }
    /// The open intent `caller` holds for `recipient`, so a client can resume it.
    pub fn open_intent(env: Env, caller: Address, recipient: Address) -> Option<u64> {
        env.storage().persistent().get(&Key::Open(caller, recipient))
    }
    pub fn sep24_status(env: Env, caller: Address, sep24_ref: BytesN<32>) -> Option<RefStatus> {
        env.storage().persistent().get(&Key::Ref(caller, sep24_ref))
    }
    pub fn evidence(env: Env, intent_id: u64) -> Vec<Evidence> {
        env.storage().persistent().get(&Key::Evidence(intent_id)).unwrap_or(Vec::new(&env))
    }
    pub fn votes(env: Env, intent_id: u64) -> Votes {
        env.storage().persistent().get(&Key::Votes(intent_id)).unwrap_or(Votes { buyer: Vec::new(&env), seller: Vec::new(&env) })
    }
    pub fn reputation(env: Env, seller: Address) -> Reputation {
        env.storage().persistent().get(&Key::Rep(seller)).unwrap_or_default()
    }
    /// Reflector reference price, `currency` per 1 USDC times 10^7.
    pub fn fair_price(env: Env, currency: Symbol) -> i128 {
        fair_price_e7(&env, &cfg(&env), &currency)
    }
    /// The extra price sources set for a currency, or for `USDC`.
    pub fn guard(env: Env, key: Symbol) -> Option<Guard> {
        env.storage().persistent().get(&Key::Guard(key))
    }
    /// How many sources back `currency`'s price right now: its primary Reflector feed (USD:
    /// the 1.00 peg) if fresh, plus each fresh extra source. For `USDC`, the peg guard's sources.
    pub fn price_sources(env: Env, currency: Symbol) -> u32 {
        let primary = currency == symbol_short!("USD") || twap(&env, &cfg(&env), &currency).is_some();
        let extra = Self::guard(env.clone(), currency).map_or(0, |g| oracle::fresh(&env, &g).len());
        primary as u32 + extra
    }
    /// Fiat (minor units) a buyer would pay for `amount` USDC from this offer.
    pub fn quote(env: Env, offer_id: u64, amount: i128) -> i128 {
        let o: Offer = load(&env, &Key::Offer(offer_id));
        fiat_due(amount, price_of(&env, &cfg(&env), &o), o.spec.fiat_decimals)
    }
    /// Price per USDC right now (fixed, or oracle + premium).
    pub fn offer_price(env: Env, offer_id: u64) -> i128 {
        let o: Offer = load(&env, &Key::Offer(offer_id));
        price_of(&env, &cfg(&env), &o)
    }
    /// Who sits on a dispute.
    pub fn panel(env: Env, intent_id: u64) -> Vec<Address> {
        env.storage().persistent().get(&Key::Panel(intent_id)).unwrap_or(Vec::new(&env))
    }
    pub fn pool(env: Env) -> Vec<Address> {
        env.storage().persistent().get(&Key::Pool).unwrap_or(Vec::new(&env))
    }
    pub fn juror(env: Env, who: Address) -> Option<Juror> {
        env.storage().persistent().get(&Key::Juror(who))
    }
    pub fn totals(env: Env) -> Totals {
        env.storage().persistent().get(&Key::Totals).unwrap_or_default()
    }
    /// The cash-out offer a remittance intent became, for tracking it.
    pub fn escrow(env: Env, seller: Address, escrow: Address) -> Option<EscrowTerms> {
        env.storage().persistent().get(&Key::Escrow(seller, escrow))
    }
    pub fn onward_offer(env: Env, intent_id: u64) -> Option<u64> {
        env.storage().persistent().get(&Key::Onward(intent_id))
    }
}

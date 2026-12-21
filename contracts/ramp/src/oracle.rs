//! Minimal Reflector (SEP-40) and RedStone clients. Only the calls Titian needs.
//! Reflector removed `twap()` from its live contracts, so the average is taken from `prices`.
use soroban_sdk::{contractclient, contracttype, Address, Env, String, Symbol, Vec, U256};

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum Asset {
    Stellar(Address),
    Other(Symbol),
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct PriceData {
    pub price: i128,
    pub timestamp: u64,
}

#[allow(dead_code)]
#[contractclient(name = "ReflectorClient")]
pub trait Reflector {
    fn lastprice(env: Env, asset: Asset) -> Option<PriceData>;
    fn prices(env: Env, asset: Asset, records: u32) -> Option<Vec<PriceData>>;
    fn decimals(env: Env) -> u32;
}

/// RedStone's multi-feed adapter (not SEP-40), copied from `stellar contract info interface`.
/// Decoded by field name: `price` has 8 decimals, both timestamps are milliseconds.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct RedStonePrice {
    pub package_timestamp: u64,
    pub price: U256,
    pub write_timestamp: u64,
}

#[allow(dead_code)]
#[contractclient(name = "RedStoneClient")]
pub trait RedStone {
    fn read_price_data_for_feed(env: Env, feed_id: String) -> RedStonePrice;
}

/// One extra price source, quoting USD per unit of the asset it names.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum Source {
    /// A Reflector (SEP-40) contract and asset symbol, read with `lastprice`.
    Reflector(Address, Symbol),
    /// A RedStone multi-feed adapter and feed id.
    RedStone(Address, String),
}

/// Extra sources the admin set for one currency, or for `USDC`: the peg every price assumes.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Guard {
    pub sources: Vec<Source>,
    /// Fresh sources needed. For a fiat currency the primary Reflector feed counts as one.
    pub quorum: u32,
    /// Oldest a source's price may be, in seconds.
    pub max_age: u64,
    /// Furthest a source may be from the reference (the primary feed, or 1.00 for USDC), bps.
    pub max_div_bps: u32,
}

/// USD per unit, times 10^14: Reflector's own scale, so its prices compare without rounding.
pub const USD_SCALE: i128 = 100_000_000_000_000;

/// The guard's fresh prices, at USD_SCALE. A source that is missing, failing, stale or
/// nonsensical is left out; the quorum decides whether what is left is enough.
pub fn fresh(env: &Env, g: &Guard) -> Vec<i128> {
    let now = env.ledger().timestamp();
    let mut out = Vec::new(env);
    for s in g.sources.iter() {
        let read = match s {
            Source::Reflector(id, sym) => {
                let o = ReflectorClient::new(env, &id);
                let p = o.try_lastprice(&Asset::Other(sym)).ok().and_then(|r| r.ok()).flatten();
                let d = o.try_decimals().ok().and_then(|r| r.ok());
                p.zip(d).and_then(|(p, d)| Some((p.price.checked_mul(USD_SCALE)? / 10i128.checked_pow(d)?, p.timestamp)))
            }
            // 8 decimals to 14; dated by when RedStone's signers priced it, not when it was written
            Source::RedStone(id, feed) => RedStoneClient::new(env, &id)
                .try_read_price_data_for_feed(&feed)
                .ok()
                .and_then(|r| r.ok())
                .and_then(|p| Some((i128::try_from(p.price.to_u128()?).ok()?.checked_mul(1_000_000)?, p.package_timestamp / 1000))),
        };
        if let Some((p, ts)) = read {
            if p > 0 && now <= ts.saturating_add(g.max_age) {
                out.push_back(p);
            }
        }
    }
    out
}

//! Vouch: people who know a seller put USDC behind them, and lose part of it when the seller cheats.
//!
//! A new seller has no record on the escrow, so buyers have nothing to go by. Here anyone can back a seller. Each time the
//! escrow's dispute panel rules against that seller, a quarter of what backs them is burned. The escrow itself is only read:
//! this contract cannot touch an order, and the escrow does not know it exists.
//!
//! Burned, not paid to anyone: if the buyer, the jurors or we earned from a slash, a seller could stage a dispute with a
//! friend, or a panel could rule for its own gain, and rob the backers. What backers earn is what the seller pays in with
//! `reward`, shared by stake.
#![no_std]

use soroban_sdk::{contract, contractclient, contracterror, contractevent, contractimpl, contracttype, panic_with_error, token, Address, Env};

#[cfg(test)]
mod test;

/// Part of a pool burned for each ruling against its seller, in basis points.
pub const SLASH_BPS: i128 = 2_500;
/// Notice before a stake can leave. Longer than an order (1 h) with its dispute (7 days) and an appeal, so nobody can walk
/// away from an order that is already going wrong.
pub const NOTICE: u64 = 14 * 86_400;
/// The smallest stake, 1 USDC: keeps share rounding below a stroop per USDC.
pub const MIN_STAKE: i128 = 10_000_000;
const DAY: u32 = 17_280;

/// The escrow's record of a seller, as `titian-ramp` returns it.
#[contracttype]
#[derive(Clone, Debug, Default, Eq, PartialEq)]
pub struct Reputation {
    pub fills: u32,
    pub volume: i128,
    pub secs: u64,
    /// Disputes the panel decided against them.
    pub lost: u32,
    pub strikes: u32,
    pub strike_at: u64,
}

#[contractclient(name = "EscrowClient")]
pub trait Escrow {
    fn reputation(env: Env, seller: Address) -> Reputation;
}

#[contracttype]
#[derive(Clone, Debug, Default, Eq, PartialEq)]
pub struct Pool {
    /// USDC behind the seller.
    pub total: i128,
    pub shares: i128,
    /// Rulings against the seller this pool has already paid for.
    pub losses: u32,
}

#[contracttype]
#[derive(Clone, Debug, Default, Eq, PartialEq)]
pub struct Stake {
    pub shares: i128,
    /// 0, or when the stake may leave. It is still at risk until it does.
    pub leaves: u64,
}

#[contracttype]
enum Key {
    Escrow,
    Usdc,
    Pool(Address),
    Stake(Address, Address),
}

#[contracterror]
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
#[repr(u32)]
pub enum Error {
    BadAmount = 1,
    NoStake = 2,
    TooEarly = 3,
    NoBackers = 4,
}

#[contractevent]
pub struct Backed {
    #[topic]
    pub seller: Address,
    #[topic]
    pub backer: Address,
    pub amount: i128,
}

#[contractevent]
pub struct Slashed {
    #[topic]
    pub seller: Address,
    pub burned: i128,
    pub losses: u32,
}

#[contractevent]
pub struct Left {
    #[topic]
    pub seller: Address,
    #[topic]
    pub backer: Address,
    pub amount: i128,
}

#[contract]
pub struct Vouch;

#[contractimpl]
impl Vouch {
    pub fn __constructor(env: Env, escrow: Address, usdc: Address) {
        env.storage().instance().set(&Key::Escrow, &escrow);
        env.storage().instance().set(&Key::Usdc, &usdc);
    }

    /// Puts `amount` USDC behind `seller`. Rulings from before a seller's first backer do not count.
    pub fn back(env: Env, backer: Address, seller: Address, amount: i128) {
        backer.require_auth();
        if amount < MIN_STAKE {
            panic_with_error!(&env, Error::BadAmount);
        }
        let mut p = settle(&env, &seller);
        let shares = if p.shares == 0 { amount } else { amount * p.shares / p.total };
        if shares <= 0 {
            panic_with_error!(&env, Error::BadAmount);
        }
        usdc(&env).transfer(&backer, env.current_contract_address(), &amount);
        p.total += amount;
        p.shares += shares;
        put(&env, &Key::Pool(seller.clone()), &p);
        let k = Key::Stake(seller.clone(), backer.clone());
        let mut s: Stake = env.storage().persistent().get(&k).unwrap_or_default();
        s.shares += shares;
        s.leaves = 0; // backing again takes back the notice
        put(&env, &k, &s);
        Backed { seller, backer, amount }.publish(&env);
    }

    /// Thanks a seller's backers, in proportion to their stakes. Sellers pay it; anyone may.
    pub fn reward(env: Env, from: Address, seller: Address, amount: i128) {
        from.require_auth();
        if amount <= 0 {
            panic_with_error!(&env, Error::BadAmount);
        }
        let mut p = settle(&env, &seller);
        if p.shares == 0 {
            panic_with_error!(&env, Error::NoBackers);
        }
        usdc(&env).transfer(&from, env.current_contract_address(), &amount);
        p.total += amount;
        put(&env, &Key::Pool(seller), &p);
    }

    /// Starts the notice. The stake keeps backing the seller until it is taken out.
    pub fn notice(env: Env, backer: Address, seller: Address) {
        backer.require_auth();
        let k = Key::Stake(seller, backer);
        let mut s: Stake = env.storage().persistent().get(&k).unwrap_or_else(|| panic_with_error!(&env, Error::NoStake));
        s.leaves = env.ledger().timestamp() + NOTICE;
        put(&env, &k, &s);
    }

    /// After the notice: takes the stake out, less any slash, plus its share of the rewards.
    pub fn leave(env: Env, backer: Address, seller: Address) -> i128 {
        backer.require_auth();
        let k = Key::Stake(seller.clone(), backer.clone());
        let s: Stake = env.storage().persistent().get(&k).unwrap_or_else(|| panic_with_error!(&env, Error::NoStake));
        if s.leaves == 0 || env.ledger().timestamp() < s.leaves {
            panic_with_error!(&env, Error::TooEarly);
        }
        let mut p = settle(&env, &seller);
        let amount = s.shares * p.total / p.shares;
        p.total -= amount;
        p.shares -= s.shares;
        env.storage().persistent().remove(&k);
        put(&env, &Key::Pool(seller.clone()), &p);
        usdc(&env).transfer(&env.current_contract_address(), &backer, &amount);
        Left { seller, backer, amount }.publish(&env);
        amount
    }

    /// Burns what new rulings against the seller cost their backers. Anyone may call it; every other call does it first.
    pub fn slash(env: Env, seller: Address) -> i128 {
        settle(&env, &seller).total
    }

    /// USDC behind a seller right now, with rulings not burned yet already taken off.
    pub fn backing(env: Env, seller: Address) -> i128 {
        due(&env, &seller).0.total
    }

    /// What `backer` would get out right now, and when they may leave (0: no notice given).
    pub fn stake(env: Env, backer: Address, seller: Address) -> (i128, u64) {
        let s: Stake = env.storage().persistent().get(&Key::Stake(seller.clone(), backer)).unwrap_or_default();
        let p = due(&env, &seller).0;
        (if p.shares == 0 { 0 } else { s.shares * p.total / p.shares }, s.leaves)
    }
}

fn usdc(env: &Env) -> token::Client<'_> {
    token::Client::new(env, &env.storage().instance().get(&Key::Usdc).unwrap())
}

fn put<V: soroban_sdk::IntoVal<Env, soroban_sdk::Val>>(env: &Env, k: &Key, v: &V) {
    env.storage().persistent().set(k, v);
    // a week at a time, restored on use, as in the escrow: whoever calls pays the rent. The contract's own storage is
    // prepaid by scripts/deploy.ts, so no backer gets that bill
    env.storage().persistent().extend_ttl(k, DAY, 7 * DAY);
}

/// The pool after every ruling so far, and what that burns.
fn due(env: &Env, seller: &Address) -> (Pool, i128) {
    let escrow: Address = env.storage().instance().get(&Key::Escrow).unwrap();
    let lost = EscrowClient::new(env, &escrow).reputation(seller).lost;
    let mut p: Pool = env.storage().persistent().get(&Key::Pool(seller.clone())).unwrap_or_default();
    let before = p.total;
    // an empty pool has nothing to lose: whoever backs next starts from today's record
    for _ in p.losses..if p.shares == 0 { p.losses } else { lost.min(p.losses + 32) } {
        p.total -= p.total * SLASH_BPS / 10_000;
    }
    p.losses = lost;
    let burned = before - p.total;
    (p, burned)
}

fn settle(env: &Env, seller: &Address) -> Pool {
    let (p, burned) = due(env, seller);
    if burned > 0 {
        usdc(env).burn(&env.current_contract_address(), &burned);
        put(env, &Key::Pool(seller.clone()), &p);
        Slashed { seller: seller.clone(), burned, losses: p.losses }.publish(env);
    }
    p
}

//! Dutch: an offer whose price falls until somebody buys.
//!
//! The seller makes this contract their offer's price manager (`set_manager` on the escrow, with the lowest premium they
//! accept) and calls `start`: from this premium over the oracle rate to that one, over so many seconds. Anyone may then call
//! `tick`, which writes the premium due right now into the escrow. The buyer who wants the lower price has every reason to
//! call it, so no server has to run. To set the price by hand again, the seller takes the manager off the offer first.
//!
//! No admin, and no power beyond a price manager's: it cannot touch the USDC, and the escrow itself refuses a premium under
//! the seller's floor or outside the oracle band.
#![no_std]

use soroban_sdk::{contract, contractclient, contracterror, contractimpl, contracttype, panic_with_error, Address, Env, Map, Symbol, TryFromVal, Val};

#[cfg(test)]
mod test;

#[contractclient(name = "EscrowClient")]
pub trait Escrow {
    /// The escrow's `Offer`, read by field name, so a field added in a later version changes nothing here.
    fn offer(env: Env, offer_id: u64) -> Map<Symbol, Val>;
    fn manage_premium(env: Env, offer_id: u64, premium_bps: i32);
}

#[contracttype]
#[derive(Clone, Debug, PartialEq)]
pub struct Auction {
    pub from_bps: i32,
    pub to_bps: i32,
    pub start: u64,
    pub secs: u64,
}

#[contracttype]
enum Key {
    Escrow,
    Auction(u64),
}

#[contracterror]
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
#[repr(u32)]
pub enum Error {
    /// The premium has to fall, over at least a minute and at most 30 days.
    BadTerms = 201,
    NoAuction = 202,
}

const DAY: u32 = 17_280;

#[contract]
pub struct Dutch;

#[contractimpl]
impl Dutch {
    pub fn __constructor(env: Env, escrow: Address) {
        env.storage().instance().set(&Key::Escrow, &escrow);
    }

    /// The offer's seller starts (or restarts) the fall, and the opening premium is set at once.
    pub fn start(env: Env, offer_id: u64, from_bps: i32, to_bps: i32, secs: u64) {
        let seller = escrow(&env).offer(&offer_id).get_unchecked(Symbol::new(&env, "seller"));
        Address::try_from_val(&env, &seller).unwrap().require_auth();
        if from_bps <= to_bps || !(60..=30 * 86_400).contains(&secs) {
            panic_with_error!(&env, Error::BadTerms);
        }
        let k = Key::Auction(offer_id);
        env.storage().persistent().set(&k, &Auction { from_bps, to_bps, start: env.ledger().timestamp(), secs });
        env.storage().persistent().extend_ttl(&k, DAY, 31 * DAY);
        Self::tick(env, offer_id);
    }

    /// The premium due right now, in basis points over the oracle rate.
    pub fn premium(env: Env, offer_id: u64) -> i32 {
        let a = Self::auction(env.clone(), offer_id).unwrap_or_else(|| panic_with_error!(&env, Error::NoAuction));
        let gone = (env.ledger().timestamp() - a.start).min(a.secs) as i64;
        // rounded in the seller's favour: the drop is cut down, so the end price is only reached at the end
        (a.from_bps as i64 - (a.from_bps as i64 - a.to_bps as i64) * gone / a.secs as i64) as i32
    }

    /// Writes the premium due right now into the escrow. Anyone may call.
    pub fn tick(env: Env, offer_id: u64) -> i32 {
        let p = Self::premium(env.clone(), offer_id);
        escrow(&env).manage_premium(&offer_id, &p);
        p
    }

    pub fn auction(env: Env, offer_id: u64) -> Option<Auction> {
        env.storage().persistent().get(&Key::Auction(offer_id))
    }
}

fn escrow(env: &Env) -> EscrowClient<'_> {
    EscrowClient::new(env, &env.storage().instance().get(&Key::Escrow).unwrap())
}

//! Titian CCTP hook: "pay by bank, receive USDC on Base".
//!
//! The buyer names this contract as their order's hook (`set_hook` on the escrow) and signs
//! `set_destination` here. At settlement the escrow approves us and calls `on_settle`; we pull the
//! USDC, burn it through Circle's TokenMessengerMinter with the `cctp-forward` hook data, and
//! Circle's forwarding service mints it to the buyer's address on the destination chain (no EVM
//! gas). Whatever we do not pull, the escrow pays to the buyer on Stellar, and if anything here
//! fails the escrow rolls our changes back and pays them everything.
#![no_std]

use soroban_sdk::{contract, contractclient, contractevent, contractimpl, contracttype, token, Address, Bytes, BytesN, Env};

#[cfg(test)]
mod test;

/// The one TokenMessengerMinter call we make (Circle CCTP v2 on Stellar).
#[contractclient(name = "TmmClient")]
pub trait Tmm {
    #[allow(clippy::too_many_arguments)]
    fn deposit_for_burn_with_hook(
        env: Env,
        caller: Address,
        amount: i128,
        destination_domain: u32,
        mint_recipient: BytesN<32>,
        burn_token: Address,
        destination_caller: BytesN<32>,
        max_fee: i128,
        min_finality_threshold: u32,
        hook_data: Bytes,
    );
}

#[contracttype]
#[derive(Clone, Debug, PartialEq)]
pub struct Config {
    pub admin: Address,
    /// The only contract allowed to call `on_settle`. Admin-updatable, for the next escrow version.
    pub escrow: Address,
    pub tmm: Address,
    pub usdc: Address,
}

/// Where a buyer wants one order's USDC: a CCTP domain (6 Base Sepolia, 26 Arc), the 32-byte
/// recipient (an EVM address left-padded), and the most the forwarding service may keep, in
/// Stellar's 7-decimal units (quote it from Iris `/v2/burn/USDC/fees/27/{domain}?forward=true`).
#[contracttype]
#[derive(Clone, Debug, PartialEq)]
pub struct Destination {
    pub domain: u32,
    pub mint_recipient: BytesN<32>,
    pub max_fee: i128,
}

#[contracttype]
enum Key {
    Config,
    /// Keyed by buyer too, so nobody can overwrite (or grief) another buyer's choice.
    Dest(u64, Address),
}

/// An order's USDC was burned on Stellar, to be minted on `domain`.
#[contractevent]
pub struct Burned {
    #[topic]
    pub intent_id: u64,
    #[topic]
    pub recipient: Address,
    pub domain: u32,
    pub mint_recipient: BytesN<32>,
    pub amount: i128,
    pub max_fee: i128,
}

/// Standard finality: Stellar attests at finalized anyway, Fast Transfer is N/A here.
const FINALITY: u32 = 2000;

#[contract]
pub struct CctpHook;

#[contractimpl]
impl CctpHook {
    pub fn __constructor(env: Env, admin: Address, escrow: Address, tmm: Address, usdc: Address) {
        env.storage().instance().set(&Key::Config, &Config { admin, escrow, tmm, usdc });
    }

    pub fn config(env: Env) -> Config {
        env.storage().instance().get(&Key::Config).unwrap()
    }

    pub fn set_escrow(env: Env, escrow: Address) {
        let mut c = Self::config(env.clone());
        c.admin.require_auth();
        c.escrow = escrow;
        env.storage().instance().set(&Key::Config, &c);
    }

    /// The buyer picks where this order's USDC lands. Signing it again replaces the choice.
    pub fn set_destination(env: Env, intent_id: u64, buyer: Address, domain: u32, mint_recipient: BytesN<32>, max_fee: i128) {
        buyer.require_auth();
        assert!(max_fee >= 0, "negative fee");
        env.storage().persistent().set(&Key::Dest(intent_id, buyer), &Destination { domain, mint_recipient, max_fee });
        env.storage().instance().extend_ttl(100_000, 500_000);
    }

    pub fn destination(env: Env, intent_id: u64, buyer: Address) -> Option<Destination> {
        env.storage().persistent().get(&Key::Dest(intent_id, buyer))
    }

    /// Called by the escrow at settlement, after it approved us for `amount`.
    pub fn on_settle(env: Env, intent_id: u64, recipient: Address, amount: i128) {
        let c = Self::config(env.clone());
        // passes only when the escrow itself is the caller
        c.escrow.require_auth();
        let k = Key::Dest(intent_id, recipient.clone());
        let Some(d) = env.storage().persistent().get::<_, Destination>(&k) else { return };
        env.storage().persistent().remove(&k);
        // ponytail: CCTP has 6 decimals, so the last Stellar digit stays with the escrow, which pays it to the buyer
        let burn = amount - amount % 10;
        if burn <= d.max_fee {
            return;
        }
        let me = env.current_contract_address();
        let usdc = token::Client::new(&env, &c.usdc);
        usdc.transfer_from(&me, &c.escrow, &me, &burn);
        usdc.approve(&me, &c.tmm, &burn, &env.ledger().sequence());
        let mut magic = [0u8; 32];
        magic[..12].copy_from_slice(b"cctp-forward");
        TmmClient::new(&env, &c.tmm).deposit_for_burn_with_hook(
            &me,
            &burn,
            &d.domain,
            &d.mint_recipient,
            &c.usdc,
            &BytesN::from_array(&env, &[0; 32]), // zero, or the forwarding service skips it
            &d.max_fee,
            &FINALITY,
            &Bytes::from_array(&env, &magic),
        );
        Burned { intent_id, recipient, domain: d.domain, mint_recipient: d.mint_recipient, amount: burn, max_fee: d.max_fee }.publish(&env);
    }
}

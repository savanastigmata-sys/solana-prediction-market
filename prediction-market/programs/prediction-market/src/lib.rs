//! Binary prediction market with a constant-product AMM (YES/NO shares).
//!
//! Design (all on-chain, devnet):
//! - The pool holds YES and NO share reserves with invariant `yes * no = k`.
//! - Buying YES with `amount` lamports mints shares from the pool:
//!     shares_out = yes_reserve * amount / (no_reserve + amount)
//!   Selling YES burns shares for lamports:
//!     payout = no_reserve * shares / (yes_reserve + shares)
//!   NO side is symmetric. Spot price of YES = no / (yes + no).
//! - The creator seeds the pool with equal YES/NO reserves (their own lamports).
//!   They act as the liquidity provider and can sweep the pool's remaining
//!   share value via `close_market` after resolution + 7 days.
//! - At resolution the winning side splits ALL collateral in the market
//!   (pool reserves + outstanding shares share the pot proportionally).
//! - No fees in v1. Devnet only. No real funds.

use anchor_lang::prelude::*;
use anchor_lang::system_program;

declare_id!("5Co3AqS1SCcyEqgGmmh66n7a9ePVSyB1nszknLrUxFAY");

pub const MAX_QUESTION_LEN: usize = 200;
pub const MIN_SEED_LAMPORTS: u64 = 10_000_000; // 0.01 SOL
pub const MIN_TRADE_LAMPORTS: u64 = 10_000; // 0.00001 SOL
pub const CLAIM_GRACE_SECONDS: i64 = 7 * 24 * 60 * 60; // 7 days to claim

#[program]
pub mod prediction_market {
    use super::*;

    /// Create a new binary market. The creator seeds the AMM pool with
    /// `seed_amount` lamports, split equally into YES/NO reserves.
    pub fn create_market(
        ctx: Context<CreateMarket>,
        question: String,
        end_time: i64,
        market_id: u64,
        seed_amount: u64,
    ) -> Result<()> {
        require!(
            !question.is_empty() && question.len() <= MAX_QUESTION_LEN,
            MarketError::InvalidQuestion
        );
        let now = Clock::get()?.unix_timestamp;
        require!(end_time > now, MarketError::InvalidEndTime);
        require!(seed_amount >= MIN_SEED_LAMPORTS, MarketError::SeedTooSmall);

        // Fund the pool: creator -> market account.
        let cpi_ctx = CpiContext::new(
            ctx.accounts.system_program.to_account_info(),
            system_program::Transfer {
                from: ctx.accounts.creator.to_account_info(),
                to: ctx.accounts.market.to_account_info(),
            },
        );
        system_program::transfer(cpi_ctx, seed_amount)?;

        let market = &mut ctx.accounts.market;
        market.creator = ctx.accounts.creator.key();
        market.question = question.clone();
        market.end_time = end_time;
        market.resolved = false;
        market.outcome = false;
        market.yes_reserve = seed_amount / 2;
        market.no_reserve = seed_amount - seed_amount / 2;
        market.total_yes_shares = 0;
        market.total_no_shares = 0;
        market.collateral = seed_amount;
        market.market_id = market_id;
        market.bump = ctx.bumps.market;

        emit!(MarketCreated {
            market: market.key(),
            creator: market.creator,
            question,
            end_time,
            seed_amount,
        });
        Ok(())
    }

    /// Buy YES shares with `amount` lamports.
    pub fn buy_yes(ctx: Context<Trade>, amount: u64) -> Result<()> {
        buy(ctx, amount, true)
    }

    /// Buy NO shares with `amount` lamports.
    pub fn buy_no(ctx: Context<Trade>, amount: u64) -> Result<()> {
        buy(ctx, amount, false)
    }

    /// Sell YES shares back to the pool for lamports.
    pub fn sell_yes(ctx: Context<Trade>, shares: u64) -> Result<()> {
        sell(ctx, shares, true)
    }

    /// Sell NO shares back to the pool for lamports.
    pub fn sell_no(ctx: Context<Trade>, shares: u64) -> Result<()> {
        sell(ctx, shares, false)
    }

    /// Resolve the market. Creator only, only after `end_time`.
    pub fn resolve_market(ctx: Context<ResolveMarket>, outcome: bool) -> Result<()> {
        let market = &mut ctx.accounts.market;
        require!(
            market.creator == ctx.accounts.creator.key(),
            MarketError::NotCreator
        );
        require!(!market.resolved, MarketError::AlreadyResolved);
        let now = Clock::get()?.unix_timestamp;
        require!(now >= market.end_time, MarketError::MarketNotEnded);

        market.resolved = true;
        market.outcome = outcome;

        emit!(MarketResolved {
            market: market.key(),
            outcome,
        });
        Ok(())
    }

    /// Claim winnings after resolution. Burns the caller's winning shares
    /// and pays their proportional share of the whole collateral pot.
    pub fn claim_winnings(ctx: Context<Claim>) -> Result<()> {
        let market = &mut ctx.accounts.market;
        let position = &mut ctx.accounts.position;
        require!(market.resolved, MarketError::MarketNotResolved);

        let (shares, pool_reserve, total_outstanding) = if market.outcome {
            (
                position.yes_shares,
                market.yes_reserve,
                market.total_yes_shares,
            )
        } else {
            (
                position.no_shares,
                market.no_reserve,
                market.total_no_shares,
            )
        };
        require!(shares > 0, MarketError::NoWinningShares);

        // Total winning shares in existence = pool inventory + outstanding.
        let total_winning = (pool_reserve as u128)
            .checked_add(total_outstanding as u128)
            .ok_or(MarketError::MathOverflow)?;
        require!(total_winning > 0, MarketError::NoWinningShares);

        let payout = (shares as u128)
            .checked_mul(market.collateral as u128)
            .ok_or(MarketError::MathOverflow)?
            .checked_div(total_winning)
            .ok_or(MarketError::MathOverflow)? as u64;
        require!(payout > 0, MarketError::ZeroPayout);
        require!(payout <= market.collateral, MarketError::MathOverflow);

        if market.outcome {
            position.yes_shares = 0;
            market.total_yes_shares = market
                .total_yes_shares
                .checked_sub(shares)
                .ok_or(MarketError::MathOverflow)?;
        } else {
            position.no_shares = 0;
            market.total_no_shares = market
                .total_no_shares
                .checked_sub(shares)
                .ok_or(MarketError::MathOverflow)?;
        }
        market.collateral = market
            .collateral
            .checked_sub(payout)
            .ok_or(MarketError::MathOverflow)?;

        // Pay out from the market PDA (signer via seeds).
        let market_id_bytes = market.market_id.to_le_bytes();
        let bump_seed = [market.bump];
        let seeds: &[&[u8]] = &[
            b"market",
            market.creator.as_ref(),
            &market_id_bytes,
            &bump_seed,
        ];
        let signer_seeds: &[&[&[u8]]] = &[seeds];
        let cpi_ctx = CpiContext::new_with_signer(
            ctx.accounts.system_program.to_account_info(),
            system_program::Transfer {
                from: market.to_account_info(),
                to: ctx.accounts.claimer.to_account_info(),
            },
            signer_seeds,
        );
        system_program::transfer(cpi_ctx, payout)?;

        emit!(Claimed {
            market: market.key(),
            claimer: ctx.accounts.claimer.key(),
            payout,
            outcome: market.outcome,
        });
        Ok(())
    }

    /// Close a resolved market after the 7-day claim grace period.
    /// Remaining lamports (pool inventory value + dust + unclaimed winnings)
    /// go back to the creator.
    pub fn close_market(ctx: Context<CloseMarket>) -> Result<()> {
        let market = &ctx.accounts.market;
        require!(
            market.creator == ctx.accounts.creator.key(),
            MarketError::NotCreator
        );
        require!(market.resolved, MarketError::MarketNotResolved);
        let now = Clock::get()?.unix_timestamp;
        require!(
            now >= market.end_time + CLAIM_GRACE_SECONDS,
            MarketError::CloseTooEarly
        );
        Ok(())
    }
}

/// Shared buy logic for both sides.
fn buy(ctx: Context<Trade>, amount: u64, is_yes: bool) -> Result<()> {
    let market = &mut ctx.accounts.market;
    let position = &mut ctx.accounts.position;
    require!(amount >= MIN_TRADE_LAMPORTS, MarketError::InvalidAmount);
    require!(!market.resolved, MarketError::AlreadyResolved);
    let now = Clock::get()?.unix_timestamp;
    require!(now < market.end_time, MarketError::MarketEnded);

    let (reserve_in, reserve_out) = if is_yes {
        (market.yes_reserve, market.no_reserve)
    } else {
        (market.no_reserve, market.yes_reserve)
    };

    // shares_out = reserve_in * amount / (reserve_out + amount)
    let shares_out = (reserve_in as u128)
        .checked_mul(amount as u128)
        .ok_or(MarketError::MathOverflow)?
        .checked_div(
            (reserve_out as u128)
                .checked_add(amount as u128)
                .ok_or(MarketError::MathOverflow)?,
        )
        .ok_or(MarketError::MathOverflow)? as u64;
    require!(shares_out > 0, MarketError::ZeroSharesOut);

    // Trader pays lamports into the market account.
    let cpi_ctx = CpiContext::new(
        ctx.accounts.system_program.to_account_info(),
        system_program::Transfer {
            from: ctx.accounts.trader.to_account_info(),
            to: market.to_account_info(),
        },
    );
    system_program::transfer(cpi_ctx, amount)?;

    if is_yes {
        market.yes_reserve = market
            .yes_reserve
            .checked_sub(shares_out)
            .ok_or(MarketError::MathOverflow)?;
        market.no_reserve = market
            .no_reserve
            .checked_add(amount)
            .ok_or(MarketError::MathOverflow)?;
        market.total_yes_shares = market
            .total_yes_shares
            .checked_add(shares_out)
            .ok_or(MarketError::MathOverflow)?;
        position.yes_shares = position
            .yes_shares
            .checked_add(shares_out)
            .ok_or(MarketError::MathOverflow)?;
    } else {
        market.no_reserve = market
            .no_reserve
            .checked_sub(shares_out)
            .ok_or(MarketError::MathOverflow)?;
        market.yes_reserve = market
            .yes_reserve
            .checked_add(amount)
            .ok_or(MarketError::MathOverflow)?;
        market.total_no_shares = market
            .total_no_shares
            .checked_add(shares_out)
            .ok_or(MarketError::MathOverflow)?;
        position.no_shares = position
            .no_shares
            .checked_add(shares_out)
            .ok_or(MarketError::MathOverflow)?;
    }
    market.collateral = market
        .collateral
        .checked_add(amount)
        .ok_or(MarketError::MathOverflow)?;

    emit!(TradeExecuted {
        market: market.key(),
        trader: ctx.accounts.trader.key(),
        side_is_yes: is_yes,
        is_buy: true,
        amount,
        shares: shares_out,
    });
    Ok(())
}

/// Shared sell logic for both sides.
fn sell(ctx: Context<Trade>, shares: u64, is_yes: bool) -> Result<()> {
    let market = &mut ctx.accounts.market;
    let position = &mut ctx.accounts.position;
    require!(shares > 0, MarketError::InvalidAmount);
    require!(!market.resolved, MarketError::AlreadyResolved);
    let now = Clock::get()?.unix_timestamp;
    require!(now < market.end_time, MarketError::MarketEnded);

    let held = if is_yes {
        position.yes_shares
    } else {
        position.no_shares
    };
    require!(shares <= held, MarketError::InsufficientShares);

    let (reserve_in, reserve_out) = if is_yes {
        (market.yes_reserve, market.no_reserve)
    } else {
        (market.no_reserve, market.yes_reserve)
    };

    // payout = reserve_out * shares / (reserve_in + shares)
    let payout = (reserve_out as u128)
        .checked_mul(shares as u128)
        .ok_or(MarketError::MathOverflow)?
        .checked_div(
            (reserve_in as u128)
                .checked_add(shares as u128)
                .ok_or(MarketError::MathOverflow)?,
        )
        .ok_or(MarketError::MathOverflow)? as u64;
    require!(payout > 0, MarketError::ZeroPayout);
    require!(payout <= market.collateral, MarketError::MathOverflow);

    if is_yes {
        market.yes_reserve = market
            .yes_reserve
            .checked_add(shares)
            .ok_or(MarketError::MathOverflow)?;
        market.no_reserve = market
            .no_reserve
            .checked_sub(payout)
            .ok_or(MarketError::MathOverflow)?;
        market.total_yes_shares = market
            .total_yes_shares
            .checked_sub(shares)
            .ok_or(MarketError::MathOverflow)?;
        position.yes_shares = position
            .yes_shares
            .checked_sub(shares)
            .ok_or(MarketError::MathOverflow)?;
    } else {
        market.no_reserve = market
            .no_reserve
            .checked_add(shares)
            .ok_or(MarketError::MathOverflow)?;
        market.yes_reserve = market
            .yes_reserve
            .checked_sub(payout)
            .ok_or(MarketError::MathOverflow)?;
        market.total_no_shares = market
            .total_no_shares
            .checked_sub(shares)
            .ok_or(MarketError::MathOverflow)?;
        position.no_shares = position
            .no_shares
            .checked_sub(shares)
            .ok_or(MarketError::MathOverflow)?;
    }
    market.collateral = market
        .collateral
        .checked_sub(payout)
        .ok_or(MarketError::MathOverflow)?;

    // Pay out from the market PDA (signer via seeds).
    let market_id_bytes = market.market_id.to_le_bytes();
    let bump_seed = [market.bump];
    let seeds: &[&[u8]] = &[
        b"market",
        market.creator.as_ref(),
        &market_id_bytes,
        &bump_seed,
    ];
    let signer_seeds: &[&[&[u8]]] = &[seeds];
    let cpi_ctx = CpiContext::new_with_signer(
        ctx.accounts.system_program.to_account_info(),
        system_program::Transfer {
            from: market.to_account_info(),
            to: ctx.accounts.trader.to_account_info(),
        },
        signer_seeds,
    );
    system_program::transfer(cpi_ctx, payout)?;

    emit!(TradeExecuted {
        market: market.key(),
        trader: ctx.accounts.trader.key(),
        side_is_yes: is_yes,
        is_buy: false,
        amount: payout,
        shares,
    });
    Ok(())
}

// ---------------------------------------------------------------- accounts

#[derive(Accounts)]
#[instruction(question: String, end_time: i64, market_id: u64, seed_amount: u64)]
pub struct CreateMarket<'info> {
    #[account(mut)]
    pub creator: Signer<'info>,
    #[account(
        init,
        payer = creator,
        space = 8 + Market::LEN,
        seeds = [b"market", creator.key().as_ref(), market_id.to_le_bytes().as_ref()],
        bump,
    )]
    pub market: Account<'info, Market>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct Trade<'info> {
    #[account(mut)]
    pub trader: Signer<'info>,
    #[account(mut, seeds = [b"market", market.creator.as_ref(), market.market_id.to_le_bytes().as_ref()], bump = market.bump)]
    pub market: Account<'info, Market>,
    #[account(
        init_if_needed,
        payer = trader,
        space = 8 + Position::LEN,
        seeds = [b"position", market.key().as_ref(), trader.key().as_ref()],
        bump,
    )]
    pub position: Account<'info, Position>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct ResolveMarket<'info> {
    #[account(mut)]
    pub creator: Signer<'info>,
    #[account(mut, seeds = [b"market", market.creator.as_ref(), market.market_id.to_le_bytes().as_ref()], bump = market.bump)]
    pub market: Account<'info, Market>,
}

#[derive(Accounts)]
pub struct Claim<'info> {
    #[account(mut)]
    pub claimer: Signer<'info>,
    #[account(mut, seeds = [b"market", market.creator.as_ref(), market.market_id.to_le_bytes().as_ref()], bump = market.bump)]
    pub market: Account<'info, Market>,
    #[account(mut, seeds = [b"position", market.key().as_ref(), claimer.key().as_ref()], bump = position.bump)]
    pub position: Account<'info, Position>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct CloseMarket<'info> {
    #[account(mut)]
    pub creator: Signer<'info>,
    #[account(mut, close = creator, seeds = [b"market", market.creator.as_ref(), market.market_id.to_le_bytes().as_ref()], bump = market.bump)]
    pub market: Account<'info, Market>,
}

// ------------------------------------------------------------------- state

#[account]
pub struct Market {
    pub creator: Pubkey,
    pub question: String,
    pub end_time: i64,
    pub resolved: bool,
    pub outcome: bool,
    pub yes_reserve: u64,
    pub no_reserve: u64,
    pub total_yes_shares: u64,
    pub total_no_shares: u64,
    pub collateral: u64,
    pub market_id: u64,
    pub bump: u8,
}

impl Market {
    // 32 + (4 + 200) + 8 + 1 + 1 + 8*5 + 8 + 1
    pub const LEN: usize = 32 + 204 + 8 + 1 + 1 + 40 + 8 + 1;
}

#[account]
pub struct Position {
    pub owner: Pubkey,
    pub market: Pubkey,
    pub yes_shares: u64,
    pub no_shares: u64,
    pub bump: u8,
}

impl Position {
    pub const LEN: usize = 32 + 32 + 8 + 8 + 1;
}

// ------------------------------------------------------------------ events

#[event]
pub struct MarketCreated {
    pub market: Pubkey,
    pub creator: Pubkey,
    pub question: String,
    pub end_time: i64,
    pub seed_amount: u64,
}

#[event]
pub struct TradeExecuted {
    pub market: Pubkey,
    pub trader: Pubkey,
    pub side_is_yes: bool,
    pub is_buy: bool,
    pub amount: u64,
    pub shares: u64,
}

#[event]
pub struct MarketResolved {
    pub market: Pubkey,
    pub outcome: bool,
}

#[event]
pub struct Claimed {
    pub market: Pubkey,
    pub claimer: Pubkey,
    pub payout: u64,
    pub outcome: bool,
}

// ------------------------------------------------------------------ errors

#[error_code]
pub enum MarketError {
    #[msg("Question must be 1-200 characters")]
    InvalidQuestion,
    #[msg("End time must be in the future")]
    InvalidEndTime,
    #[msg("Seed amount too small (min 0.01 SOL)")]
    SeedTooSmall,
    #[msg("Amount too small")]
    InvalidAmount,
    #[msg("Market has already ended")]
    MarketEnded,
    #[msg("Market has not ended yet")]
    MarketNotEnded,
    #[msg("Market is already resolved")]
    AlreadyResolved,
    #[msg("Market is not resolved yet")]
    MarketNotResolved,
    #[msg("Only the market creator can do this")]
    NotCreator,
    #[msg("Not enough shares in this position")]
    InsufficientShares,
    #[msg("Trade results in zero shares")]
    ZeroSharesOut,
    #[msg("No winning shares to claim")]
    NoWinningShares,
    #[msg("Payout is zero")]
    ZeroPayout,
    #[msg("Too early to close the market (7-day claim grace period)")]
    CloseTooEarly,
    #[msg("Arithmetic overflow")]
    MathOverflow,
}

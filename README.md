# Bitcoin Volatility Buffer Calculator

An interactive, zero-build single-page calculator for testing a **fiat-runway + Bitcoin volatility-harvesting** strategy against **Buy & Hold (Surplus-Only DCA)** and **All Cash**.

**Live App:** https://ramontayag.github.io/btc-volatility-buffer/

## How the Strategy Works
1. Hold an **N-year fiat buffer** covering living expenses.
2. Pay monthly living expenses from the buffer while investing **100% of monthly net cash flow** into Bitcoin.
3. Replenish the buffer by selling winning BTC lots when they rise by a **dynamic M% threshold** (factoring in capital gains tax gross-up).
4. As the buffer runway shrinks, **M% scales down** so you refill on smaller bounces rather than becoming a forced seller—paired with an optional **bear-market circuit breaker** that pauses BTC buys if the buffer hits a safety floor.

## Features
- **Rolling Historical Win Rate** across every historical start month (`2015–present`, bundled daily BTC/USD dataset + automatic live Coinbase updates when online). Click any bar to inspect that exact run.
- **3-Way Comparison:** Volatility Buffer vs. Surplus-Only Buy & Hold vs. All Cash (market value, after-tax liquidation value, BTC accumulated, taxes paid, min buffer runway).
- **Jurisdiction & Tax Engine:** Presets for US, Germany, Portugal, UK, Canada, Australia, 0% CGT, and Custom (short-term vs. long-term rates, holding periods, annual allowance, and `Tax-Optimized` / `FIFO` / `LIFO` / `HIFO` lot selection).
- **Configurable Cadence & Granularity:** Monthly / Weekly / Daily checks and Exact Top-Up vs. Whole Winning Lot selling.
- **Transaction & Tax Lot Ledger** with CSV export and shareable URL settings.
- **Mobile-friendly** responsive layout with collapsible settings drawer.

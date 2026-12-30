// Bitcoin Volatility Buffer — Simulation, Tax Lot & Rolling Win-Rate Engine
// Runs completely client-side in plain JS (no build step required).

(function (global) {
  'use strict';

  const JURISDICTIONS = {
    us: {
      name: 'United States',
      shortTermTaxRate: 24,
      longTermTaxRate: 15,
      longTermMonths: 12,
      annualAllowance: 0,
      defaultLotMethod: 'tax_opt',
      note: 'Short-term (<12 mo) taxed as ordinary income; long-term (>=12 mo) at 0/15/20%. SpecID allowed.'
    },
    germany: {
      name: 'Germany',
      shortTermTaxRate: 42,
      longTermTaxRate: 0,
      longTermMonths: 12,
      annualAllowance: 1080,
      defaultLotMethod: 'fifo',
      note: 'Crypto held >=12 months is 0% tax. Short-term gains under ~€1,000/yr exempt. FIFO standard.'
    },
    portugal: {
      name: 'Portugal',
      shortTermTaxRate: 28,
      longTermTaxRate: 0,
      longTermMonths: 12,
      annualAllowance: 0,
      defaultLotMethod: 'fifo',
      note: 'Short-term (<365 days) taxed at 28%; long-term (>=365 days) is 0%.'
    },
    uk: {
      name: 'United Kingdom',
      shortTermTaxRate: 20,
      longTermTaxRate: 20,
      longTermMonths: 12,
      annualAllowance: 3800,
      defaultLotMethod: 'fifo',
      note: 'Flat CGT (18%/24% bands, ~20% default) with ~£3,000 ($3,800) annual tax-free allowance.'
    },
    canada: {
      name: 'Canada',
      shortTermTaxRate: 20,
      longTermTaxRate: 20,
      longTermMonths: 12,
      annualAllowance: 0,
      defaultLotMethod: 'fifo',
      note: '50% capital gains inclusion rate (~20% effective rate at 40% marginal bracket).'
    },
    australia: {
      name: 'Australia',
      shortTermTaxRate: 37,
      longTermTaxRate: 18.5,
      longTermMonths: 12,
      annualAllowance: 0,
      defaultLotMethod: 'tax_opt',
      note: '50% CGT discount for assets held >=12 months. Parcel selection (SpecID) allowed.'
    },
    zero: {
      name: '0% CGT (SG / UAE / CH)',
      shortTermTaxRate: 0,
      longTermTaxRate: 0,
      longTermMonths: 12,
      annualAllowance: 0,
      defaultLotMethod: 'fifo',
      note: 'Zero capital gains tax on individual crypto investments.'
    },
    custom: {
      name: 'Custom Jurisdiction',
      shortTermTaxRate: 25,
      longTermTaxRate: 15,
      longTermMonths: 12,
      annualAllowance: 0,
      defaultLotMethod: 'tax_opt',
      note: 'Configure your own short-term/long-term rates, holding period, and annual allowance.'
    }
  };

  function parseDateMs(iso) {
    // UTC midnight timestamp
    return Date.UTC(
      parseInt(iso.slice(0, 4), 10),
      parseInt(iso.slice(5, 7), 10) - 1,
      parseInt(iso.slice(8, 10), 10)
    );
  }

  function addYearsIso(iso, years) {
    const y = parseInt(iso.slice(0, 4), 10) + years;
    const m = iso.slice(5, 7);
    let d = parseInt(iso.slice(8, 10), 10);
    if (m === '02' && d === 29) d = 28;
    return `${y}-${m}-${String(d).padStart(2, '0')}`;
  }

  function buildPriceIndex(prices) {
    const dates = new Array(prices.length);
    const closes = new Float64Array(prices.length);
    const timestamps = new Float64Array(prices.length);
    const dateToIdx = new Map();
    for (let i = 0; i < prices.length; i++) {
      dates[i] = prices[i][0];
      closes[i] = prices[i][1];
      timestamps[i] = parseDateMs(prices[i][0]);
      dateToIdx.set(prices[i][0], i);
    }
    return { dates, closes, timestamps, dateToIdx, length: prices.length };
  }

  function findDateIndex(index, isoDate) {
    if (index.dateToIdx.has(isoDate)) return index.dateToIdx.get(isoDate);
    // Binary search for first date >= isoDate
    let lo = 0;
    let hi = index.length - 1;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (index.dates[mid] < isoDate) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  }

  function getDynamicThreshold(bufferFillRatio, mMinPct, mMaxPct) {
    const clamped = Math.max(0, Math.min(1, bufferFillRatio));
    return mMinPct + clamped * (mMaxPct - mMinPct);
  }

  function getLotTaxRate(holdingDays, params) {
    const ltDays = params.longTermMonths === 12 ? 365 : Math.round(params.longTermMonths * 30.4375);
    return (holdingDays >= ltDays ? params.longTermTaxRate : params.shortTermTaxRate) / 100;
  }

  function computeLiquidationValue(lots, finalPrice, finalTs, params, remainingAllowance) {
    let totalGross = 0;
    let totalTax = 0;
    let allow = remainingAllowance;
    const msPerDay = 86400000;
    const feeRate = (params.tradingFeePct || 0) / 100;
    const effPrice = finalPrice * (1 - feeRate);
    for (let i = 0; i < lots.length; i++) {
      const lot = lots[i];
      if (lot.btc <= 1e-12) continue;
      const gross = lot.btc * effPrice;
      const gain = lot.btc * (effPrice - lot.costBasis);
      totalGross += gross;
      if (gain > 0) {
        const holdingDays = (finalTs - lot.buyTs) / msPerDay;
        const rate = getLotTaxRate(holdingDays, params);
        const taxable = Math.max(0, gain - allow);
        allow = Math.max(0, allow - gain);
        totalTax += taxable * rate;
      }
    }
    return totalGross - totalTax;
  }

  function findWorstDrawdownMonth(priceIndex, startIdx, endIdx) {
    let peak = priceIndex.closes[startIdx];
    let worstDd = -1;
    let worstMonth = 12;
    let seenMonth = '';
    let monthNum = 0;
    for (let i = startIdx; i <= endIdx; i++) {
      const mKey = priceIndex.dates[i].slice(0, 7);
      if (mKey !== seenMonth) {
        seenMonth = mKey;
        monthNum++;
      }
      const p = priceIndex.closes[i];
      if (p > peak) peak = p;
      const dd = peak > 0 ? (peak - p) / peak : 0;
      if (monthNum >= 6 && dd > worstDd) {
        worstDd = dd;
        worstMonth = monthNum;
      }
    }
    return worstMonth;
  }

  function runSimulation(priceIndex, params, options) {
    const detailed = !options || options.detailed !== false;
    const startIdx = findDateIndex(priceIndex, params.startDate);
    const endIsoTarget = addYearsIso(priceIndex.dates[startIdx], params.horizonYears);
    const endIdx = Math.min(priceIndex.length - 1, findDateIndex(priceIndex, endIsoTarget));

    if (endIdx <= startIdx + 25) {
      return null;
    }

    const msPerDay = 86400000;
    const minHoldDays = params.minHoldMonths === 12 ? 365 : Math.round((params.minHoldMonths || 0) * 30.4375);
    const monthlyFiatRate = (params.fiatApy || 0) / 100 / 12;
    const annualInflation = (params.expenseInflation || 0) / 100;
    const feeRate = Math.max(0, Math.min(0.1, (params.tradingFeePct || 0) / 100));

    // Determine layoff shock window (1-indexed monthsElapsed)
    const layoffDur = Math.max(0, Math.round(params.layoffMonths || 0));
    let layoffStartMonth = -1;
    if (layoffDur > 0) {
      if (params.layoffTiming === 'month_12') layoffStartMonth = 12;
      else if (params.layoffTiming === 'month_24') layoffStartMonth = 24;
      else layoffStartMonth = findWorstDrawdownMonth(priceIndex, startIdx, endIdx);
    }

    let curExpenses = params.monthlyExpenses;
    let targetBuffer = params.bufferYears * 12 * curExpenses;

    // Strategy 1: All Cash
    let cashOnly = targetBuffer;

    // Strategy 2: Surplus-Only Buy & Hold
    let bhFiat = targetBuffer;
    let bhBtc = 0;
    const bhLots = detailed ? [] : null;
    let bhTotalInvested = 0;
    let bhFeesPaid = 0;

    // Strategy 3: Volatility Buffer (Ours)
    let vbBuffer = targetBuffer;
    const vbLots = [];
    let vbBtc = 0;
    let vbTaxesPaid = 0;
    let vbFeesPaid = 0;
    let vbShortTermSales = 0;
    let vbLongTermSales = 0;
    let vbTotalSellEvents = 0;
    let vbForcedSells = 0;
    let vbCircuitBreakerMonths = 0;
    let vbLayoffMonthsHit = 0;
    let vbTotalBoughtUsd = 0;
    let vbTotalSoldUsd = 0;
    let vbRealizedGains = 0;

    let minBufferMonths = params.bufferYears * 12;
    let minBufferDate = priceIndex.dates[startIdx];
    let peakVbNw = targetBuffer;
    let maxVbDrawdown = 0;
    let peakBhNw = targetBuffer;
    let maxBhDrawdown = 0;

    let currentYear = parseInt(priceIndex.dates[startIdx].slice(0, 4), 10);
    let remainingAllowance = params.annualAllowance || 0;
    let yearLossCarry = 0; // offsets gains within same calendar year

    const series = detailed ? [] : null;
    const ledger = detailed ? [] : null;
    const sellMarkers = detailed ? [] : null;

    let prevMonthKey = '';
    let monthsElapsed = 0;
    let dayCounter = 0;

    // Helper: sell BTC from vbLots
    function executeSell(dateStr, ts, price, neededNetCash, isForced, sellMode, thresholdPct) {
      let remainingNeed = neededNetCash;
      let totalBtcSold = 0;
      let totalGross = 0;
      let totalTax = 0;
      let totalGain = 0;
      let stCount = 0;
      let ltCount = 0;

      const effPrice = price * (1 - feeRate);

      // Filter candidate lots
      const candidates = [];
      for (let i = 0; i < vbLots.length; i++) {
        const lot = vbLots[i];
        if (lot.btc <= 1e-12) continue;
        const holdingDays = (ts - lot.buyTs) / msPerDay;
        const rate = getLotTaxRate(holdingDays, params);
        const grossGainPct = ((effPrice - lot.costBasis) / lot.costBasis) * 100;
        const netGainPct = (((effPrice - lot.costBasis) * (1 - rate)) / lot.costBasis) * 100;

        if (!isForced) {
          if (holdingDays < minHoldDays) continue;
          const metric = params.gainBasis === 'gross' ? grossGainPct : netGainPct;
          if (metric < thresholdPct) continue;
        }
        candidates.push({
          lot,
          holdingDays,
          rate,
          grossGainPct,
          netGainPct,
          // Effective tax cost per dollar of gross proceeds
          taxPerDollar: effPrice > lot.costBasis ? (rate * (effPrice - lot.costBasis)) / effPrice : 0
        });
      }

      if (candidates.length === 0) return 0;

      // Sort candidates by lotMethod
      if (params.lotMethod === 'fifo') {
        candidates.sort((a, b) => a.lot.buyTs - b.lot.buyTs);
      } else if (params.lotMethod === 'lifo') {
        candidates.sort((a, b) => b.lot.buyTs - a.lot.buyTs);
      } else if (params.lotMethod === 'hifo') {
        candidates.sort((a, b) => b.lot.costBasis - a.lot.costBasis);
      } else {
        // tax_opt: lowest tax per dollar freed, then oldest first
        candidates.sort((a, b) => {
          const diff = a.taxPerDollar - b.taxPerDollar;
          if (Math.abs(diff) > 1e-9) return diff;
          return a.lot.buyTs - b.lot.buyTs;
        });
      }

      const ltDays = params.longTermMonths === 12 ? 365 : Math.round(params.longTermMonths * 30.4375);

      for (let i = 0; i < candidates.length; i++) {
        if (remainingNeed <= 0.01) break;
        const c = candidates[i];
        const lot = c.lot;
        const r = c.rate;
        const P = effPrice;
        const B = lot.costBasis;
        const isLt = c.holdingDays >= ltDays;

        // Calculate full-lot sale metrics (net of trading fee)
        const fullGross = lot.btc * P;
        const fullGain = lot.btc * (P - B);
        let fullTax = 0;
        const availShield = remainingAllowance + yearLossCarry;

        if (fullGain > 0) {
          const taxable = Math.max(0, fullGain - availShield);
          fullTax = taxable * r;
        }
        const fullNet = fullGross - fullTax;

        let sellBtc;
        if (sellMode === 'whole_lot' && !isForced) {
          sellBtc = lot.btc;
        } else if (fullNet <= remainingNeed + 0.01) {
          sellBtc = lot.btc;
        } else {
          // Exact partial lot top-up with tax & fee gross-up
          if (P <= B || r === 0) {
            sellBtc = Math.min(lot.btc, remainingNeed / P);
          } else {
            // Try zero-tax within availShield first
            const xNoTax = remainingNeed / P;
            if (xNoTax * (P - B) <= availShield) {
              sellBtc = Math.min(lot.btc, xNoTax);
            } else {
              const denom = P - r * (P - B);
              const xGrossed = denom > 0 ? (remainingNeed - r * availShield) / denom : lot.btc;
              sellBtc = Math.max(0, Math.min(lot.btc, xGrossed));
            }
          }
        }

        if (sellBtc <= 1e-12) continue;

        const sellFee = sellBtc * price * feeRate;
        const gross = sellBtc * P;
        const gain = sellBtc * (P - B);
        let tax = 0;

        if (gain > 0) {
          let gRem = gain;
          if (yearLossCarry > 0) {
            const usedLoss = Math.min(yearLossCarry, gRem);
            yearLossCarry -= usedLoss;
            gRem -= usedLoss;
          }
          if (remainingAllowance > 0 && gRem > 0) {
            const usedAllow = Math.min(remainingAllowance, gRem);
            remainingAllowance -= usedAllow;
            gRem -= usedAllow;
          }
          tax = gRem * r;
        } else if (gain < 0) {
          yearLossCarry += Math.abs(gain);
        }

        const net = gross - tax;
        lot.btc -= sellBtc;
        vbBtc = Math.max(0, vbBtc - sellBtc);
        vbBuffer += net;
        vbTaxesPaid += tax;
        vbFeesPaid += sellFee;
        vbTotalSoldUsd += gross;
        vbRealizedGains += gain;

        remainingNeed -= net;
        totalBtcSold += sellBtc;
        totalGross += gross;
        totalTax += tax;
        totalGain += gain;
        if (isLt) ltCount++;
        else stCount++;
      }

      // Clean up depleted lots
      for (let i = vbLots.length - 1; i >= 0; i--) {
        if (vbLots[i].btc <= 1e-12) vbLots.splice(i, 1);
      }

      if (totalBtcSold > 0) {
        vbTotalSellEvents++;
        vbShortTermSales += stCount;
        vbLongTermSales += ltCount;
        if (isForced) vbForcedSells++;

        if (detailed) {
          const eventType = isForced ? 'FORCED_SELL' : 'SELL';
          sellMarkers.push({
            date: dateStr,
            price,
            btcSold: totalBtcSold,
            netCash: totalGross - totalTax,
            tax: totalTax,
            forced: isForced,
            thresholdPct
          });
          ledger.push({
            date: dateStr,
            type: eventType,
            price,
            btcDelta: -totalBtcSold,
            grossUsd: totalGross,
            gainUsd: totalGain,
            taxUsd: totalTax,
            netCashUsd: totalGross - totalTax,
            bufferAfter: vbBuffer,
            bufferMonths: vbBuffer / curExpenses,
            note: isForced
              ? 'Forced sell (buffer depleted)'
              : `Refill @ >=${thresholdPct.toFixed(1)}% (${ltCount} LT, ${stCount} ST)`
          });
        }
      }
      return totalGross - totalTax;
    }

    for (let idx = startIdx; idx <= endIdx; idx++) {
      const dateStr = priceIndex.dates[idx];
      const ts = priceIndex.timestamps[idx];
      const price = priceIndex.closes[idx];
      const yr = parseInt(dateStr.slice(0, 4), 10);
      const monthKey = dateStr.slice(0, 7);

      if (yr !== currentYear) {
        currentYear = yr;
        remainingAllowance = params.annualAllowance || 0;
        yearLossCarry = 0;
      }

      // Determine if today is a payday (first available day of each month, or end-of-month)
      const isLastDayOfMonth =
        idx === endIdx || priceIndex.dates[idx + 1].slice(0, 7) !== monthKey;

      if (isLastDayOfMonth && monthKey !== prevMonthKey) {
        prevMonthKey = monthKey;
        monthsElapsed++;

        // Apply annual inflation at each 12-month mark
        if (annualInflation > 0 && monthsElapsed > 1 && (monthsElapsed - 1) % 12 === 0) {
          curExpenses = curExpenses * (1 + annualInflation);
          targetBuffer = params.bufferYears * 12 * curExpenses;
        }

        const isLayoff =
          layoffStartMonth > 0 &&
          monthsElapsed >= layoffStartMonth &&
          monthsElapsed < layoffStartMonth + layoffDur;
        const income = isLayoff ? 0 : params.monthlyIncome;
        const surplus = income - curExpenses;

        // 1. All Cash
        cashOnly = cashOnly * (1 + monthlyFiatRate) + surplus;

        // 2. Buy & Hold (Surplus-Only DCA)
        bhFiat = bhFiat * (1 + monthlyFiatRate);
        if (surplus > 0) {
          const bhFee = surplus * feeRate;
          const boughtBtc = (surplus - bhFee) / price;
          bhBtc += boughtBtc;
          bhFeesPaid += bhFee;
          bhTotalInvested += surplus;
          if (detailed) {
            bhLots.push({ buyTs: ts, costBasis: surplus / boughtBtc, btc: boughtBtc });
          }
        } else {
          bhFiat += surplus;
        }

        // 3. Volatility Buffer (Ours)
        vbBuffer = vbBuffer * (1 + monthlyFiatRate);
        const floorUsd = (params.circuitBreakerMonths || 0) * curExpenses;
        const triggerBreaker = !isLayoff && params.circuitBreakerEnabled && vbBuffer < floorUsd;

        if (isLayoff) {
          vbLayoffMonthsHit++;
          if (vbBuffer >= curExpenses) {
            vbBuffer -= curExpenses;
          } else {
            const shortfall = curExpenses - vbBuffer;
            vbBuffer = 0;
            if (vbBtc > 1e-12) {
              executeSell(dateStr, ts, price, shortfall, true, 'topup', -999);
            }
            vbBuffer -= shortfall;
          }
          if (detailed) {
            ledger.push({
              date: dateStr,
              type: 'LAYOFF',
              price,
              btcDelta: 0,
              grossUsd: 0,
              gainUsd: 0,
              taxUsd: 0,
              netCashUsd: -curExpenses,
              bufferAfter: vbBuffer,
              bufferMonths: vbBuffer / curExpenses,
              note: 'Layoff shock ($0 income): living off fiat buffer'
            });
          }
        } else if (triggerBreaker) {
          // Circuit breaker: pay expenses from income, put surplus into buffer
          vbBuffer += surplus;
          vbCircuitBreakerMonths++;
          if (detailed) {
            ledger.push({
              date: dateStr,
              type: 'BREAKER',
              price,
              btcDelta: 0,
              grossUsd: surplus,
              gainUsd: 0,
              taxUsd: 0,
              netCashUsd: surplus,
              bufferAfter: vbBuffer,
              bufferMonths: vbBuffer / curExpenses,
              note: `Circuit breaker (<${params.circuitBreakerMonths} mo): paused BTC buy`
            });
          }
        } else {
          // Pay living expenses from fiat buffer
          if (vbBuffer >= curExpenses) {
            vbBuffer -= curExpenses;
          } else {
            const shortfall = curExpenses - vbBuffer;
            vbBuffer = 0;
            // Forced sell from BTC if we have any
            if (vbBtc > 1e-12) {
              executeSell(dateStr, ts, price, shortfall, true, 'topup', -999);
            }
            vbBuffer -= shortfall;
            // If forced sell raised enough, vbBuffer is ~0; if BTC wasn't enough, vbBuffer < 0
          }

          // Buy BTC with 100% of monthly income (net of trading fee)
          if (income > 0) {
            const buyFee = income * feeRate;
            const boughtBtc = (income - buyFee) / price;
            vbBtc += boughtBtc;
            vbFeesPaid += buyFee;
            vbTotalBoughtUsd += income;
            vbLots.push({
              buyDate: dateStr,
              buyTs: ts,
              costBasis: income / boughtBtc,
              btc: boughtBtc
            });
            if (detailed) {
              ledger.push({
                date: dateStr,
                type: 'BUY',
                price,
                btcDelta: boughtBtc,
                grossUsd: income,
                gainUsd: 0,
                taxUsd: 0,
                netCashUsd: -curExpenses,
                bufferAfter: vbBuffer,
                bufferMonths: vbBuffer / curExpenses,
                note: 'Full cash-flow BTC buy; expenses paid from buffer'
              });
            }
          }
        }
      }

      // Check for profit-taking buffer replenishment based on cadence
      const shouldCheck =
        params.checkCadence === 'daily' ||
        (params.checkCadence === 'weekly' && dayCounter % 7 === 0) ||
        (params.checkCadence === 'monthly' && isLastDayOfMonth);

      if (shouldCheck && vbBuffer < targetBuffer - 1 && vbBtc > 1e-12) {
        const fillRatio = targetBuffer > 0 ? vbBuffer / targetBuffer : 1;
        const thresholdPct = getDynamicThreshold(fillRatio, params.mMinPct, params.mMaxPct);
        const needed = targetBuffer - vbBuffer;
        executeSell(dateStr, ts, price, needed, false, params.sellGranularity, thresholdPct);
      }

      // Track runway & drawdowns on monthly boundaries (or final day)
      if (isLastDayOfMonth || idx === endIdx) {
        const bufMonths = curExpenses > 0 ? vbBuffer / curExpenses : 0;
        if (bufMonths < minBufferMonths) {
          minBufferMonths = bufMonths;
          minBufferDate = dateStr;
        }

        const vbNw = vbBuffer + vbBtc * price;
        const bhNw = bhFiat + bhBtc * price;

        if (vbNw > peakVbNw) peakVbNw = vbNw;
        const vbDd = peakVbNw > 0 ? ((peakVbNw - vbNw) / peakVbNw) * 100 : 0;
        if (vbDd > maxVbDrawdown) maxVbDrawdown = vbDd;

        if (bhNw > peakBhNw) peakBhNw = bhNw;
        const bhDd = peakBhNw > 0 ? ((peakBhNw - bhNw) / peakBhNw) * 100 : 0;
        if (bhDd > maxBhDrawdown) maxBhDrawdown = bhDd;

        if (detailed) {
          series.push({
            date: dateStr,
            price,
            cashNw: cashOnly,
            bhNw,
            vbNw,
            bhBtc,
            vbBtc,
            vbBuffer,
            bufferMonths: bufMonths,
            targetBufferMonths: params.bufferYears * 12
          });
        }
      }

      dayCounter++;
    }

    const finalPrice = priceIndex.closes[endIdx];
    const finalTs = priceIndex.timestamps[endIdx];
    const finalCashNw = cashOnly;
    const finalBhNw = bhFiat + bhBtc * finalPrice;
    const finalVbNw = vbBuffer + vbBtc * finalPrice;

    let finalVbAfterTax = null;
    let finalBhAfterTax = null;
    if (detailed) {
      finalVbAfterTax = vbBuffer + computeLiquidationValue(vbLots, finalPrice, finalTs, params, remainingAllowance);
      finalBhAfterTax = bhFiat + computeLiquidationValue(bhLots, finalPrice, finalTs, params, params.annualAllowance || 0);
    }

    return {
      startDate: priceIndex.dates[startIdx],
      endDate: priceIndex.dates[endIdx],
      startPrice: priceIndex.closes[startIdx],
      endPrice: finalPrice,
      monthsElapsed,
      cash: {
        finalNw: finalCashNw
      },
      buyHold: {
        finalNw: finalBhNw,
        afterTaxNw: finalBhAfterTax,
        btc: bhBtc,
        fiat: bhFiat,
        feesPaid: bhFeesPaid,
        maxDrawdown: maxBhDrawdown
      },
      volBuffer: {
        finalNw: finalVbNw,
        afterTaxNw: finalVbAfterTax,
        btc: vbBtc,
        fiat: vbBuffer,
        taxesPaid: vbTaxesPaid,
        feesPaid: vbFeesPaid,
        realizedGains: vbRealizedGains,
        shortTermSales: vbShortTermSales,
        longTermSales: vbLongTermSales,
        sellEvents: vbTotalSellEvents,
        forcedSells: vbForcedSells,
        circuitBreakerMonths: vbCircuitBreakerMonths,
        layoffMonthsHit: vbLayoffMonthsHit,
        minBufferMonths,
        minBufferDate,
        maxDrawdown: maxVbDrawdown,
        openLotsCount: vbLots.length
      },
      diffVsBhUsd: finalVbNw - finalBhNw,
      diffVsBhPct: finalBhNw > 0 ? ((finalVbNw - finalBhNw) / finalBhNw) * 100 : 0,
      diffVsCashPct: finalCashNw > 0 ? ((finalVbNw - finalCashNw) / finalCashNw) * 100 : 0,
      beatBh: finalVbNw > finalBhNw,
      beatBhBtc: vbBtc > bhBtc,
      beatCash: finalVbNw > finalCashNw,
      series,
      sellMarkers,
      ledger
    };
  }

  function runRollingWinRate(priceIndex, params) {
    // Run starting on the 1st of every available month where horizonYears fits
    const lastDate = priceIndex.dates[priceIndex.length - 1];
    const maxStartDate = addYearsIso(lastDate, -params.horizonYears);

    const windows = [];
    let seenMonth = '';
    for (let i = 0; i < priceIndex.length; i++) {
      const d = priceIndex.dates[i];
      if (d > maxStartDate) break;
      const mKey = d.slice(0, 7);
      if (mKey === seenMonth) continue;
      seenMonth = mKey;

      const sim = runSimulation(priceIndex, Object.assign({}, params, { startDate: d }), { detailed: false });
      if (!sim) continue;
      windows.push({
        startDate: sim.startDate,
        endDate: sim.endDate,
        startPrice: sim.startPrice,
        endPrice: sim.endPrice,
        cashNw: sim.cash.finalNw,
        bhNw: sim.buyHold.finalNw,
        vbNw: sim.volBuffer.finalNw,
        bhBtc: sim.buyHold.btc,
        vbBtc: sim.volBuffer.btc,
        diffVsBhPct: sim.diffVsBhPct,
        diffVsBhUsd: sim.diffVsBhUsd,
        beatBh: sim.beatBh,
        beatBhBtc: sim.beatBhBtc,
        beatCash: sim.beatCash,
        forcedSells: sim.volBuffer.forcedSells,
        minBufferMonths: sim.volBuffer.minBufferMonths,
        taxesPaid: sim.volBuffer.taxesPaid
      });
    }

    if (windows.length === 0) {
      return { count: 0, windows: [] };
    }

    const n = windows.length;
    const winsBh = windows.filter((w) => w.beatBh).length;
    const winsBhBtc = windows.filter((w) => w.beatBhBtc).length;
    const winsCash = windows.filter((w) => w.beatCash).length;
    const forcedCount = windows.filter((w) => w.forcedSells > 0).length;

    const sortedDiffs = windows.map((w) => w.diffVsBhPct).sort((a, b) => a - b);
    const medianDiffPct =
      n % 2 === 1 ? sortedDiffs[(n - 1) >> 1] : (sortedDiffs[n / 2 - 1] + sortedDiffs[n / 2]) / 2;

    let best = windows[0];
    let worst = windows[0];
    for (let i = 1; i < n; i++) {
      if (windows[i].diffVsBhPct > best.diffVsBhPct) best = windows[i];
      if (windows[i].diffVsBhPct < worst.diffVsBhPct) worst = windows[i];
    }

    return {
      count: n,
      winRateVsBh: (winsBh / n) * 100,
      winRateBtcVsBh: (winsBhBtc / n) * 100,
      winRateVsCash: (winsCash / n) * 100,
      forcedSellRate: (forcedCount / n) * 100,
      medianDiffPct,
      bestWindow: best,
      worstWindow: worst,
      windows
    };
  }

  global.BtcBufferEngine = {
    JURISDICTIONS,
    buildPriceIndex,
    getDynamicThreshold,
    runSimulation,
    runRollingWinRate
  };
})(typeof window !== 'undefined' ? window : globalThis);

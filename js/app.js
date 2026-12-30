// Application controller: binds UI state, fetches optional live BTC candles, updates charts & ledger

(function () {
  'use strict';

  const Engine = window.BtcBufferEngine;
  const Charts = window.BtcBufferCharts;

  let priceRows = window.BTC_PRICE_DATA.prices.slice();
  let priceIndex = Engine.buildPriceIndex(priceRows);
  let lastSim = null;
  let useLogScale = false;
  let ledgerFilter = 'all';

  const state = {
    monthlyIncome: 8000,
    monthlyExpenses: 5000,
    bufferYears: 2,
    fiatApy: 4,
    expenseInflation: 0,
    mMaxPct: 50,
    mMinPct: 5,
    gainBasis: 'net',
    sellGranularity: 'topup',
    checkCadence: 'monthly',
    circuitBreakerEnabled: true,
    circuitBreakerMonths: 3,
    minHoldMonths: 0,
    jurisdiction: 'us',
    shortTermTaxRate: 24,
    longTermTaxRate: 15,
    longTermMonths: 12,
    annualAllowance: 0,
    lotMethod: 'tax_opt',
    horizonYears: 5,
    startDate: '2020-01-01',
    tradingFeePct: 0.25,
    layoffMonths: 0,
    layoffTiming: 'worst_dd'
  };

  function $(id) {
    return document.getElementById(id);
  }

  function loadFromQuery() {
    const qs = new URLSearchParams(window.location.search);
    if (!qs.toString()) return;
    Object.keys(state).forEach((k) => {
      if (!qs.has(k)) return;
      const raw = qs.get(k);
      if (typeof state[k] === 'boolean') state[k] = raw === 'true' || raw === '1';
      else if (typeof state[k] === 'number') {
        const n = Number(raw);
        if (!Number.isNaN(n)) state[k] = n;
      } else {
        state[k] = raw;
      }
    });
  }

  function syncControlsFromState() {
    $('monthlyIncome').value = state.monthlyIncome;
    $('monthlyExpenses').value = state.monthlyExpenses;
    $('bufferYears').value = state.bufferYears;
    $('bufferYearsVal').textContent = state.bufferYears + ' yr (' + Math.round(state.bufferYears * 12) + ' mo)';
    $('fiatApy').value = state.fiatApy;
    $('expenseInflation').value = state.expenseInflation;

    $('mMaxPct').value = state.mMaxPct;
    $('mMaxVal').textContent = '+' + state.mMaxPct + '%';
    $('mMinPct').value = state.mMinPct;
    $('mMinVal').textContent = '+' + state.mMinPct + '%';

    $('circuitBreakerEnabled').checked = state.circuitBreakerEnabled;
    $('circuitBreakerMonths').value = state.circuitBreakerMonths;
    $('circuitBreakerMonths').disabled = !state.circuitBreakerEnabled;
    $('minHoldMonths').value = state.minHoldMonths;

    $('jurisdiction').value = state.jurisdiction;
    $('shortTermTaxRate').value = state.shortTermTaxRate;
    $('longTermTaxRate').value = state.longTermTaxRate;
    $('longTermMonths').value = state.longTermMonths;
    $('annualAllowance').value = state.annualAllowance;
    $('lotMethod').value = state.lotMethod;
    $('jurisdictionNote').textContent = (Engine.JURISDICTIONS[state.jurisdiction] || Engine.JURISDICTIONS.custom).note;

    $('horizonYears').value = state.horizonYears;
    $('startDate').value = state.startDate;
    $('startDate').min = priceIndex.dates[0];
    $('startDate').max = priceIndex.dates[priceIndex.length - 35];

    $('tradingFeePct').value = state.tradingFeePct;
    $('layoffMonths').value = state.layoffMonths;
    $('layoffTiming').value = state.layoffTiming;
    $('layoffTiming').disabled = state.layoffMonths <= 0;

    updateSegmented('gainBasisSeg', state.gainBasis);
    updateSegmented('sellGranularitySeg', state.sellGranularity);
    updateSegmented('checkCadenceSeg', state.checkCadence);
    updateThresholdPreview();
  }

  function updateSegmented(id, value) {
    const el = $(id);
    if (!el) return;
    el.querySelectorAll('button').forEach((b) => {
      b.classList.toggle('active', b.dataset.val === value);
    });
  }

  function updateThresholdPreview() {
    const levels = [1, 0.75, 0.5, 0.2];
    const ids = ['th100', 'th75', 'th50', 'th20'];
    levels.forEach((f, i) => {
      const m = Engine.getDynamicThreshold(f, state.mMinPct, state.mMaxPct);
      $(ids[i]).textContent = '+' + m.toFixed(1) + '%';
    });
  }

  function renderPricePill(isLive) {
    const latest = priceRows[priceRows.length - 1];
    $('spotPrice').textContent = Charts.fmtUsd(latest[1]);
    $('spotDate').textContent = latest[0] + (isLive ? ' · Live' : ' · Bundled');
    $('spotDot').className = 'dot' + (isLive ? '' : ' bundled');
  }

  async function tryFetchLivePrices() {
    try {
      const res = await fetch('https://api.exchange.coinbase.com/products/BTC-USD/candles?granularity=86400');
      if (!res.ok) return;
      const candles = await res.json();
      if (!Array.isArray(candles) || candles.length === 0) return;

      const lastBundledDate = priceRows[priceRows.length - 1][0];
      const map = new Map(priceRows);
      let updated = false;
      candles.forEach((c) => {
        const iso = new Date(c[0] * 1000).toISOString().slice(0, 10);
        const close = Math.round(Number(c[4]) * 100) / 100;
        if (iso >= lastBundledDate && close > 0) {
          map.set(iso, close);
          updated = true;
        }
      });
      if (updated) {
        priceRows = Array.from(map.entries()).sort((a, b) => (a[0] < b[0] ? -1 : 1));
        priceIndex = Engine.buildPriceIndex(priceRows);
        renderPricePill(true);
        recompute();
      }
    } catch (_) {
      // Silently stay on bundled dataset
    }
  }

  function renderLedger(sim) {
    const tbody = $('ledgerBody');
    if (!sim || !sim.ledger) {
      tbody.innerHTML = '';
      return;
    }
    const rows = sim.ledger.filter((e) => {
      if (ledgerFilter === 'sells') return e.type === 'SELL' || e.type === 'FORCED_SELL';
      if (ledgerFilter === 'alerts') return e.type === 'FORCED_SELL' || e.type === 'BREAKER' || e.type === 'LAYOFF';
      return true;
    });

    $('ledgerCount').textContent = rows.length + ' events';

    const html = rows
      .map((e) => {
        const tagClass =
          e.type === 'BUY'
            ? 'tag-buy'
            : e.type === 'SELL'
            ? 'tag-sell'
            : e.type === 'FORCED_SELL'
            ? 'tag-forced'
            : e.type === 'LAYOFF'
            ? 'tag-layoff'
            : 'tag-breaker';
        const btcStr = e.btcDelta === 0 ? '—' : (e.btcDelta > 0 ? '+' : '') + e.btcDelta.toFixed(5);
        return `<tr>
          <td class="num">${e.date}</td>
          <td><span class="tag ${tagClass}">${e.type.replace('_', ' ')}</span></td>
          <td class="num">${Charts.fmtUsd(e.price)}</td>
          <td class="num">${btcStr}</td>
          <td class="num">${Charts.fmtUsd(e.grossUsd)}</td>
          <td class="num ${e.gainUsd > 0 ? 'pos' : e.gainUsd < 0 ? 'neg' : ''}">${e.gainUsd === 0 ? '—' : Charts.fmtUsd(e.gainUsd)}</td>
          <td class="num">${e.taxUsd > 0 ? Charts.fmtUsd(e.taxUsd) : '—'}</td>
          <td class="num">${Charts.fmtUsd(e.bufferAfter)} (${e.bufferMonths.toFixed(1)}m)</td>
          <td style="color:var(--text-muted)">${e.note}</td>
        </tr>`;
      })
      .join('');
    tbody.innerHTML = html || '<tr><td colspan="9" style="text-align:center;color:var(--text-dim);padding:16px">No events match this filter.</td></tr>';
  }

  function exportLedgerCsv() {
    if (!lastSim || !lastSim.ledger) return;
    const header = ['Date', 'Type', 'BTC_Price', 'BTC_Delta', 'Gross_USD', 'Realized_Gain_USD', 'Tax_USD', 'Net_Cash_USD', 'Buffer_After_USD', 'Buffer_Months', 'Note'];
    const lines = [header.join(',')];
    lastSim.ledger.forEach((e) => {
      lines.push([
        e.date,
        e.type,
        e.price.toFixed(2),
        e.btcDelta.toFixed(8),
        e.grossUsd.toFixed(2),
        e.gainUsd.toFixed(2),
        e.taxUsd.toFixed(2),
        e.netCashUsd.toFixed(2),
        e.bufferAfter.toFixed(2),
        e.bufferMonths.toFixed(2),
        '"' + e.note.replace(/"/g, '""') + '"'
      ].join(','));
    });
    const blob = new Blob([lines.join('\n')], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `btc-vol-buffer-${lastSim.startDate}-to-${lastSim.endDate}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  }

  function recompute() {
    // Ensure mMinPct <= mMaxPct
    if (state.mMinPct > state.mMaxPct) {
      state.mMinPct = state.mMaxPct;
      $('mMinPct').value = state.mMinPct;
      $('mMinVal').textContent = '+' + state.mMinPct + '%';
    }
    updateThresholdPreview();

    const surplus = state.monthlyIncome - state.monthlyExpenses;
    $('surplusNote').textContent =
      surplus >= 0
        ? `Monthly surplus: ${Charts.fmtUsd(surplus)}/mo · Initial buffer: ${Charts.fmtUsd(state.bufferYears * 12 * state.monthlyExpenses)}`
        : `Expenses exceed income by ${Charts.fmtUsd(-surplus)}/mo`;

    // 1. Rolling win rate
    const rolling = Engine.runRollingWinRate(priceIndex, state);
    $('rollingSubtitle').textContent = `${rolling.count} rolling ${state.horizonYears}-year start months (${priceIndex.dates[0].slice(0, 7)} onward) — click any bar to inspect`;
    if (rolling.count > 0) {
      $('kpiWinBh').textContent = rolling.winRateVsBh.toFixed(0) + '%';
      $('kpiWinBh').className = 'kpi-value num ' + (rolling.winRateVsBh >= 50 ? 'pos' : 'neg');
      $('kpiWinBhSub').textContent = `Median diff: ${Charts.fmtPct(rolling.medianDiffPct, true)} vs B&H`;

      $('kpiWinBtc').textContent = rolling.winRateBtcVsBh.toFixed(0) + '%';
      $('kpiWinBtc').className = 'kpi-value num ' + (rolling.winRateBtcVsBh >= 50 ? 'btc-color' : '');
      $('kpiWinBtcSub').textContent = `Best: ${Charts.fmtPct(rolling.bestWindow.diffVsBhPct, true)} (${rolling.bestWindow.startDate.slice(0, 7)})`;

      $('kpiWinCash').textContent = rolling.winRateVsCash.toFixed(0) + '%';
      $('kpiWinCash').className = 'kpi-value num ' + (rolling.winRateVsCash >= 50 ? 'pos' : 'neg');
      $('kpiWinCashSub').textContent = `Worst vs B&H: ${Charts.fmtPct(rolling.worstWindow.diffVsBhPct, true)} (${rolling.worstWindow.startDate.slice(0, 7)})`;

      $('kpiForced').textContent = rolling.forcedSellRate.toFixed(0) + '%';
      $('kpiForced').className = 'kpi-value num ' + (rolling.forcedSellRate === 0 ? 'pos' : 'neg');
      $('kpiForcedSub').textContent = state.circuitBreakerEnabled
        ? `Circuit breaker ON (<${state.circuitBreakerMonths} mo)`
        : 'Circuit breaker OFF';
    }

    Charts.renderRollingChart($('rollingChart'), rolling, state.startDate, (pickedDate) => {
      state.startDate = pickedDate;
      $('startDate').value = pickedDate;
      recompute();
    });

    // 2. Detailed simulation for selected start date
    const sim = Engine.runSimulation(priceIndex, state, { detailed: true });
    lastSim = sim;
    if (!sim) return;

    const layoffTag = sim.volBuffer.layoffMonthsHit > 0 ? ` · ${sim.volBuffer.layoffMonthsHit}m Layoff Shock` : '';
    $('runRangeLabel').textContent = `${sim.startDate} → ${sim.endDate} (${sim.monthsElapsed} mo · BTC ${Charts.fmtUsd(sim.startPrice)} → ${Charts.fmtUsd(sim.endPrice)}${layoffTag})`;

    // Strategy 3: Volatility Buffer
    $('vbNw').textContent = Charts.fmtUsd(sim.volBuffer.finalNw);
    $('vbDelta').innerHTML = `<span class="${sim.diffVsBhPct >= 0 ? 'pos' : 'neg'}">${Charts.fmtPct(sim.diffVsBhPct, true)} (${Charts.fmtUsd(sim.diffVsBhUsd)}) vs Buy &amp; Hold</span>`;
    $('vbAfterTax').textContent = Charts.fmtUsd(sim.volBuffer.afterTaxNw);
    $('vbBtc').textContent = sim.volBuffer.btc.toFixed(4) + ' BTC';
    $('vbFiat').textContent = Charts.fmtUsd(sim.volBuffer.fiat);
    $('vbTaxes').textContent = `${Charts.fmtUsd(sim.volBuffer.taxesPaid)} (${sim.volBuffer.longTermSales} LT / ${sim.volBuffer.shortTermSales} ST)`;
    $('vbFees').textContent = Charts.fmtUsd(sim.volBuffer.feesPaid);
    $('vbMinBuf').textContent = `${sim.volBuffer.minBufferMonths.toFixed(1)} mo (${sim.volBuffer.minBufferDate.slice(0, 7)})`;
    $('vbSafety').innerHTML =
      sim.volBuffer.forcedSells > 0
        ? `<span class="neg">${sim.volBuffer.forcedSells} forced sell(s)</span>`
        : `<span class="pos">0 forced sells</span>${sim.volBuffer.circuitBreakerMonths > 0 ? ` · ${sim.volBuffer.circuitBreakerMonths}m breaker` : ''}`;

    // Strategy 2: Buy & Hold
    $('bhNw').textContent = Charts.fmtUsd(sim.buyHold.finalNw);
    const bhVsCash = sim.cash.finalNw > 0 ? ((sim.buyHold.finalNw - sim.cash.finalNw) / sim.cash.finalNw) * 100 : 0;
    $('bhDelta').innerHTML = `<span class="${bhVsCash >= 0 ? 'pos' : 'neg'}">${Charts.fmtPct(bhVsCash, true)} vs All Cash</span>`;
    $('bhAfterTax').textContent = Charts.fmtUsd(sim.buyHold.afterTaxNw);
    $('bhBtc').textContent = sim.buyHold.btc.toFixed(4) + ' BTC';
    $('bhFiat').textContent = Charts.fmtUsd(sim.buyHold.fiat);
    $('bhFees').textContent = Charts.fmtUsd(sim.buyHold.feesPaid);
    $('bhDd').textContent = '-' + sim.buyHold.maxDrawdown.toFixed(1) + '%';

    // Strategy 1: All Cash
    $('cashNw').textContent = Charts.fmtUsd(sim.cash.finalNw);
    $('cashDelta').innerHTML = `<span style="color:var(--text-muted)">Baseline (${state.fiatApy}% APY, 0% BTC)</span>`;
    $('cashDiffVb').innerHTML = `<span class="${sim.diffVsCashPct >= 0 ? 'pos' : 'neg'}">${Charts.fmtPct(sim.diffVsCashPct, true)} (Vol Buffer vs Cash)</span>`;

    // Charts & Ledger
    Charts.renderNetWorthChart($('nwChart'), sim, useLogScale);
    Charts.renderBufferChart($('bufferChart'), sim, state);
    renderLedger(sim);
  }

  function bindEvents() {
    const numBindings = [
      'monthlyIncome',
      'monthlyExpenses',
      'fiatApy',
      'expenseInflation',
      'circuitBreakerMonths',
      'minHoldMonths',
      'shortTermTaxRate',
      'longTermTaxRate',
      'longTermMonths',
      'annualAllowance',
      'horizonYears',
      'tradingFeePct',
      'layoffMonths'
    ];
    numBindings.forEach((id) => {
      $(id).addEventListener('input', (e) => {
        const v = Number(e.target.value);
        if (!Number.isNaN(v)) {
          state[id] = v;
          if (id === 'layoffMonths') {
            $('layoffTiming').disabled = v <= 0;
          }
          if (['shortTermTaxRate', 'longTermTaxRate', 'longTermMonths', 'annualAllowance'].includes(id)) {
            state.jurisdiction = 'custom';
            $('jurisdiction').value = 'custom';
            $('jurisdictionNote').textContent = Engine.JURISDICTIONS.custom.note;
          }
          recompute();
        }
      });
    });

    $('layoffTiming').addEventListener('change', (e) => {
      state.layoffTiming = e.target.value;
      recompute();
    });

    $('bufferYears').addEventListener('input', (e) => {
      state.bufferYears = Number(e.target.value);
      $('bufferYearsVal').textContent = state.bufferYears + ' yr (' + Math.round(state.bufferYears * 12) + ' mo)';
      recompute();
    });

    $('mMaxPct').addEventListener('input', (e) => {
      state.mMaxPct = Number(e.target.value);
      $('mMaxVal').textContent = '+' + state.mMaxPct + '%';
      recompute();
    });

    $('mMinPct').addEventListener('input', (e) => {
      state.mMinPct = Number(e.target.value);
      $('mMinVal').textContent = '+' + state.mMinPct + '%';
      recompute();
    });

    $('circuitBreakerEnabled').addEventListener('change', (e) => {
      state.circuitBreakerEnabled = e.target.checked;
      $('circuitBreakerMonths').disabled = !state.circuitBreakerEnabled;
      recompute();
    });

    $('jurisdiction').addEventListener('change', (e) => {
      const key = e.target.value;
      state.jurisdiction = key;
      const preset = Engine.JURISDICTIONS[key];
      if (preset && key !== 'custom') {
        state.shortTermTaxRate = preset.shortTermTaxRate;
        state.longTermTaxRate = preset.longTermTaxRate;
        state.longTermMonths = preset.longTermMonths;
        state.annualAllowance = preset.annualAllowance;
        state.lotMethod = preset.defaultLotMethod;
        syncControlsFromState();
      } else {
        $('jurisdictionNote').textContent = Engine.JURISDICTIONS.custom.note;
      }
      recompute();
    });

    $('lotMethod').addEventListener('change', (e) => {
      state.lotMethod = e.target.value;
      recompute();
    });

    $('startDate').addEventListener('change', (e) => {
      if (e.target.value) {
        state.startDate = e.target.value;
        recompute();
      }
    });

    // Segmented controls
    [
      ['gainBasisSeg', 'gainBasis'],
      ['sellGranularitySeg', 'sellGranularity'],
      ['checkCadenceSeg', 'checkCadence']
    ].forEach(([elId, key]) => {
      $(elId).querySelectorAll('button').forEach((btn) => {
        btn.addEventListener('click', () => {
          state[key] = btn.dataset.val;
          updateSegmented(elId, state[key]);
          recompute();
        });
      });
    });

    // Cycle presets
    document.querySelectorAll('.preset-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.startDate = btn.dataset.start;
        if (btn.dataset.horizon) state.horizonYears = Number(btn.dataset.horizon);
        syncControlsFromState();
        recompute();
      });
    });

    // Log/linear toggle
    $('scaleSeg').querySelectorAll('button').forEach((btn) => {
      btn.addEventListener('click', () => {
        useLogScale = btn.dataset.val === 'log';
        updateSegmented('scaleSeg', btn.dataset.val);
        if (lastSim) Charts.renderNetWorthChart($('nwChart'), lastSim, useLogScale);
      });
    });

    // Ledger filter
    $('ledgerFilterSeg').querySelectorAll('button').forEach((btn) => {
      btn.addEventListener('click', () => {
        ledgerFilter = btn.dataset.val;
        updateSegmented('ledgerFilterSeg', ledgerFilter);
        renderLedger(lastSim);
      });
    });

    $('exportCsvBtn').addEventListener('click', exportLedgerCsv);

    const mobileBtn = $('mobileControlsBtn');
    const sidebar = $('sidebar');
    if (mobileBtn && sidebar) {
      mobileBtn.addEventListener('click', () => {
        const isCollapsed = sidebar.classList.toggle('collapsed');
        mobileBtn.setAttribute('aria-expanded', String(!isCollapsed));
      });
    }

    $('shareBtn').addEventListener('click', () => {
      const qs = new URLSearchParams();
      Object.keys(state).forEach((k) => qs.set(k, String(state[k])));
      const url = window.location.origin + window.location.pathname + '?' + qs.toString();
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(url).then(() => {
          $('shareBtn').textContent = 'Copied Link!';
          setTimeout(() => ($('shareBtn').textContent = 'Share Settings'), 1600);
        });
      }
    });
  }

  // Boot
  loadFromQuery();
  syncControlsFromState();
  renderPricePill(false);
  bindEvents();
  recompute();
  tryFetchLivePrices();
})();

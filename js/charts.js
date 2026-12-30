// Lightweight zero-dependency SVG chart renderers with hover tooltips & click handlers

(function (global) {
  'use strict';

  function fmtUsd(v) {
    if (v === null || v === undefined || Number.isNaN(v)) return '—';
    const abs = Math.abs(v);
    const sign = v < 0 ? '-' : '';
    if (abs >= 1e6) return sign + '$' + (abs / 1e6).toFixed(2) + 'M';
    if (abs >= 1e3) return sign + '$' + Math.round(abs).toLocaleString('en-US');
    return sign + '$' + abs.toFixed(0);
  }

  function fmtCompact(v) {
    const abs = Math.abs(v);
    const sign = v < 0 ? '-' : '';
    if (abs >= 1e6) return sign + '$' + (abs / 1e6).toFixed(1) + 'M';
    if (abs >= 1e3) return sign + '$' + (abs / 1e3).toFixed(0) + 'k';
    return sign + '$' + abs.toFixed(0);
  }

  function fmtPct(v, showPlus) {
    const s = showPlus && v > 0 ? '+' : '';
    return s + v.toFixed(1) + '%';
  }

  function positionTooltip(container, tooltip, clientX, clientY) {
    const rect = container.getBoundingClientRect();
    let x = clientX - rect.left + 12;
    let y = clientY - rect.top - 12;
    tooltip.style.display = 'block';
    const tw = tooltip.offsetWidth;
    const th = tooltip.offsetHeight;
    if (x + tw > rect.width - 8) x = clientX - rect.left - tw - 12;
    if (y + th > rect.height - 8) y = rect.height - th - 8;
    if (y < 4) y = 4;
    if (x < 4) x = 4;
    tooltip.style.left = x + 'px';
    tooltip.style.top = y + 'px';
  }

  // 1. Rolling Win-Rate Clickable Bar Chart
  function renderRollingChart(container, rolling, selectedStartDate, onSelectStart) {
    container.innerHTML = '';
    if (!rolling || !rolling.windows || rolling.windows.length === 0) {
      container.innerHTML = '<div class="helper">Not enough historical data for this horizon.</div>';
      return;
    }

    const wins = rolling.windows;
    const W = 920;
    const H = 185;
    const pad = { top: 14, right: 16, bottom: 26, left: 48 };
    const cw = W - pad.left - pad.right;
    const ch = H - pad.top - pad.bottom;

    const maxAbs = Math.max(10, ...wins.map((w) => Math.abs(w.diffVsBhPct)));
    const yMin = -maxAbs * 1.08;
    const yMax = maxAbs * 1.08;
    const yScale = (v) => pad.top + ch - ((v - yMin) / (yMax - yMin)) * ch;
    const yZero = yScale(0);
    const barW = Math.max(2, cw / wins.length - 1.5);
    const step = cw / wins.length;

    const ticks = [-maxAbs, -maxAbs / 2, 0, maxAbs / 2, maxAbs];
    let gridHtml = '';
    ticks.forEach((t) => {
      const y = yScale(t);
      const isZero = Math.abs(t) < 1e-6;
      gridHtml += `<line x1="${pad.left}" y1="${y}" x2="${W - pad.right}" y2="${y}" stroke="${isZero ? '#475569' : '#1e293b'}" stroke-width="${isZero ? 1.2 : 1}" />`;
      gridHtml += `<text x="${pad.left - 6}" y="${y + 3}" text-anchor="end" fill="#8fa1bc" font-size="10">${t > 0 ? '+' : ''}${Math.round(t)}%</text>`;
    });

    // X-axis year labels
    let lastYear = '';
    let xLabels = '';
    wins.forEach((w, i) => {
      const yr = w.startDate.slice(0, 4);
      if (yr !== lastYear) {
        lastYear = yr;
        const x = pad.left + i * step + step / 2;
        xLabels += `<text x="${x}" y="${H - 7}" text-anchor="middle" fill="#8fa1bc" font-size="10">${yr}</text>`;
      }
    });

    const selectedMonth = selectedStartDate ? selectedStartDate.slice(0, 7) : '';
    let barsHtml = '';
    wins.forEach((w, i) => {
      const x = pad.left + i * step + (step - barW) / 2;
      const yVal = yScale(w.diffVsBhPct);
      const y = Math.min(yZero, yVal);
      const h = Math.max(1.5, Math.abs(yVal - yZero));
      const isSelected = w.startDate.slice(0, 7) === selectedMonth;
      const fill = w.diffVsBhPct >= 0 ? '#10b981' : '#f43f5e';
      const opacity = isSelected ? 1 : 0.78;
      const stroke = isSelected ? '#ffffff' : 'none';
      const sw = isSelected ? 1.5 : 0;
      barsHtml += `<rect class="roll-bar" data-idx="${i}" x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${barW.toFixed(1)}" height="${h.toFixed(1)}" rx="1.5" fill="${fill}" fill-opacity="${opacity}" stroke="${stroke}" stroke-width="${sw}" style="cursor:pointer" />`;
      // Tiny forced-sell dot at bottom if forcedSells > 0
      if (w.forcedSells > 0) {
        barsHtml += `<circle cx="${(x + barW / 2).toFixed(1)}" cy="${H - 22}" r="2" fill="#f7931a" pointer-events="none" />`;
      }
    });

    container.innerHTML = `
      <svg class="chart-svg" viewBox="0 0 ${W} ${H}" preserveAspectRatio="xMidYMid meet">
        ${gridHtml}
        ${barsHtml}
        ${xLabels}
      </svg>
      <div class="chart-tooltip"></div>
    `;

    const tooltip = container.querySelector('.chart-tooltip');
    container.querySelectorAll('.roll-bar').forEach((el) => {
      el.addEventListener('mousemove', (e) => {
        const w = wins[Number(el.dataset.idx)];
        tooltip.innerHTML = `
          <div class="tt-title">${w.startDate} → ${w.endDate}</div>
          <div class="tt-row"><span>vs Buy &amp; Hold</span><strong class="${w.diffVsBhPct >= 0 ? 'pos' : 'neg'}">${fmtPct(w.diffVsBhPct, true)} (${fmtUsd(w.diffVsBhUsd)})</strong></div>
          <div class="tt-row"><span>Vol Buffer NW</span><strong>${fmtUsd(w.vbNw)}</strong></div>
          <div class="tt-row"><span>Buy &amp; Hold NW</span><strong>${fmtUsd(w.bhNw)}</strong></div>
          <div class="tt-row"><span>Min Buffer</span><strong>${w.minBufferMonths.toFixed(1)} mo</strong></div>
          <div class="tt-row"><span>Taxes Paid</span><strong>${fmtUsd(w.taxesPaid)}</strong></div>
          <div style="margin-top:4px;color:#8fa1bc;font-size:10px">Click bar to inspect this run</div>
        `;
        positionTooltip(container, tooltip, e.clientX, e.clientY);
      });
      el.addEventListener('mouseleave', () => {
        tooltip.style.display = 'none';
      });
      el.addEventListener('click', () => {
        const w = wins[Number(el.dataset.idx)];
        if (onSelectStart) onSelectStart(w.startDate);
      });
    });
  }

  // 2. Net Worth Comparison Line Chart
  function renderNetWorthChart(container, sim, useLog) {
    container.innerHTML = '';
    if (!sim || !sim.series || sim.series.length < 2) return;

    const s = sim.series;
    const W = 920;
    const H = 260;
    const pad = { top: 14, right: 18, bottom: 26, left: 60 };
    const cw = W - pad.left - pad.right;
    const ch = H - pad.top - pad.bottom;

    const allVals = [];
    s.forEach((p) => {
      allVals.push(p.vbNw, p.bhNw, p.cashNw);
    });
    const rawMin = Math.max(1, Math.min(...allVals));
    const rawMax = Math.max(...allVals);

    const xScale = (i) => pad.left + (i / (s.length - 1)) * cw;
    const yScale = (v) => {
      if (useLog) {
        const lv = Math.log10(Math.max(1, v));
        const lMin = Math.log10(rawMin * 0.9);
        const lMax = Math.log10(rawMax * 1.1);
        return pad.top + ch - ((lv - lMin) / Math.max(1e-6, lMax - lMin)) * ch;
      }
      const lo = 0;
      const hi = rawMax * 1.08;
      return pad.top + ch - ((v - lo) / Math.max(1, hi - lo)) * ch;
    };

    // Gridlines
    let gridHtml = '';
    const tickCount = 4;
    for (let t = 0; t <= tickCount; t++) {
      const ratio = t / tickCount;
      let val;
      if (useLog) {
        const lMin = Math.log10(rawMin * 0.9);
        const lMax = Math.log10(rawMax * 1.1);
        val = Math.pow(10, lMin + ratio * (lMax - lMin));
      } else {
        val = ratio * rawMax * 1.08;
      }
      const y = yScale(val);
      gridHtml += `<line x1="${pad.left}" y1="${y}" x2="${W - pad.right}" y2="${y}" stroke="#1e293b" stroke-width="1" />`;
      gridHtml += `<text x="${pad.left - 8}" y="${y + 3}" text-anchor="end" fill="#8fa1bc" font-size="10">${fmtCompact(val)}</text>`;
    }

    // X-axis labels (~6 evenly spaced)
    let xLabels = '';
    const labelCount = Math.min(6, s.length - 1);
    for (let k = 0; k <= labelCount; k++) {
      const idx = Math.round((k / labelCount) * (s.length - 1));
      const x = xScale(idx);
      xLabels += `<text x="${x}" y="${H - 7}" text-anchor="middle" fill="#8fa1bc" font-size="10">${s[idx].date.slice(0, 7)}</text>`;
    }

    function buildPath(key) {
      return s
        .map((p, i) => `${i === 0 ? 'M' : 'L'}${xScale(i).toFixed(1)},${yScale(p[key]).toFixed(1)}`)
        .join(' ');
    }

    container.innerHTML = `
      <svg class="chart-svg" viewBox="0 0 ${W} ${H}" preserveAspectRatio="xMidYMid meet">
        ${gridHtml}
        <path d="${buildPath('cashNw')}" fill="none" stroke="#94a3b8" stroke-width="1.8" stroke-dasharray="4 3" />
        <path d="${buildPath('bhNw')}" fill="none" stroke="#38bdf8" stroke-width="2.2" />
        <path d="${buildPath('vbNw')}" fill="none" stroke="#f7931a" stroke-width="2.6" />
        <line class="hover-line" x1="0" y1="${pad.top}" x2="0" y2="${H - pad.bottom}" stroke="#64748b" stroke-width="1" stroke-dasharray="3 3" visibility="hidden" />
        <rect class="hit-area" x="${pad.left}" y="${pad.top}" width="${cw}" height="${ch}" fill="transparent" />
        ${xLabels}
      </svg>
      <div class="chart-tooltip"></div>
    `;

    const svg = container.querySelector('svg');
    const hoverLine = container.querySelector('.hover-line');
    const hitArea = container.querySelector('.hit-area');
    const tooltip = container.querySelector('.chart-tooltip');

    hitArea.addEventListener('mousemove', (e) => {
      const rect = svg.getBoundingClientRect();
      const relX = ((e.clientX - rect.left) / rect.width) * W;
      const frac = Math.max(0, Math.min(1, (relX - pad.left) / cw));
      const idx = Math.round(frac * (s.length - 1));
      const pt = s[idx];
      const cx = xScale(idx);

      hoverLine.setAttribute('x1', cx);
      hoverLine.setAttribute('x2', cx);
      hoverLine.setAttribute('visibility', 'visible');

      tooltip.innerHTML = `
        <div class="tt-title">${pt.date} · BTC ${fmtUsd(pt.price)}</div>
        <div class="tt-row"><span class="btc-color">Vol Buffer</span><strong>${fmtUsd(pt.vbNw)} (${pt.vbBtc.toFixed(3)} BTC)</strong></div>
        <div class="tt-row"><span class="blue-color">Buy &amp; Hold</span><strong>${fmtUsd(pt.bhNw)} (${pt.bhBtc.toFixed(3)} BTC)</strong></div>
        <div class="tt-row"><span style="color:#94a3b8">All Cash</span><strong>${fmtUsd(pt.cashNw)}</strong></div>
      `;
      positionTooltip(container, tooltip, e.clientX, e.clientY);
    });

    hitArea.addEventListener('mouseleave', () => {
      hoverLine.setAttribute('visibility', 'hidden');
      tooltip.style.display = 'none';
    });
  }

  // 3. Buffer Runway + BTC Price + Sell Markers Chart
  function renderBufferChart(container, sim, params) {
    container.innerHTML = '';
    if (!sim || !sim.series || sim.series.length < 2) return;

    const s = sim.series;
    const W = 920;
    const H = 220;
    const pad = { top: 14, right: 56, bottom: 26, left: 48 };
    const cw = W - pad.left - pad.right;
    const ch = H - pad.top - pad.bottom;

    const maxMonths = Math.max(params.bufferYears * 12 * 1.15, ...s.map((p) => p.bufferMonths)) * 1.05;
    const minMonths = Math.min(0, ...s.map((p) => p.bufferMonths));
    const maxPrice = Math.max(...s.map((p) => p.price)) * 1.08;
    const minPrice = Math.min(...s.map((p) => p.price)) * 0.92;

    const xScale = (i) => pad.left + (i / (s.length - 1)) * cw;
    const yBuf = (m) => pad.top + ch - ((m - minMonths) / Math.max(1, maxMonths - minMonths)) * ch;
    const yPrice = (p) => pad.top + ch - ((p - minPrice) / Math.max(1, maxPrice - minPrice)) * ch;

    // Date-to-index map for sell markers
    const dateIdx = new Map();
    s.forEach((pt, i) => dateIdx.set(pt.date.slice(0, 7), i));

    let gridHtml = '';
    for (let t = 0; t <= 4; t++) {
      const mVal = minMonths + (t / 4) * (maxMonths - minMonths);
      const y = yBuf(mVal);
      gridHtml += `<line x1="${pad.left}" y1="${y}" x2="${W - pad.right}" y2="${y}" stroke="#1e293b" stroke-width="1" />`;
      gridHtml += `<text x="${pad.left - 6}" y="${y + 3}" text-anchor="end" fill="#8fa1bc" font-size="10">${Math.round(mVal)}m</text>`;

      const pVal = minPrice + (t / 4) * (maxPrice - minPrice);
      gridHtml += `<text x="${W - pad.right + 6}" y="${y + 3}" text-anchor="start" fill="#64748b" font-size="10">${fmtCompact(pVal)}</text>`;
    }

    // Target buffer & circuit breaker lines
    const yTarget = yBuf(params.bufferYears * 12);
    const targetLine = `<line x1="${pad.left}" y1="${yTarget}" x2="${W - pad.right}" y2="${yTarget}" stroke="#10b981" stroke-opacity="0.55" stroke-width="1.2" stroke-dasharray="4 4" />`;
    let floorLine = '';
    if (params.circuitBreakerEnabled && params.circuitBreakerMonths > 0) {
      const yFloor = yBuf(params.circuitBreakerMonths);
      floorLine = `<line x1="${pad.left}" y1="${yFloor}" x2="${W - pad.right}" y2="${yFloor}" stroke="#f43f5e" stroke-opacity="0.65" stroke-width="1.2" stroke-dasharray="3 3" />`;
    }

    // Buffer area & line
    const bufPath = s
      .map((p, i) => `${i === 0 ? 'M' : 'L'}${xScale(i).toFixed(1)},${yBuf(p.bufferMonths).toFixed(1)}`)
      .join(' ');
    const yZero = yBuf(0);
    const areaPath = `${bufPath} L${xScale(s.length - 1).toFixed(1)},${yZero.toFixed(1)} L${xScale(0).toFixed(1)},${yZero.toFixed(1)} Z`;

    // BTC price line
    const pricePath = s
      .map((p, i) => `${i === 0 ? 'M' : 'L'}${xScale(i).toFixed(1)},${yPrice(p.price).toFixed(1)}`)
      .join(' ');

    // Sell markers on BTC price line
    let markersHtml = '';
    (sim.sellMarkers || []).forEach((m) => {
      const idx = dateIdx.get(m.date.slice(0, 7));
      if (idx === undefined) return;
      const cx = xScale(idx);
      const cy = yPrice(m.price);
      const color = m.forced ? '#f43f5e' : '#10b981';
      markersHtml += `<circle cx="${cx.toFixed(1)}" cy="${cy.toFixed(1)}" r="3.6" fill="${color}" stroke="#0b0f17" stroke-width="1.2" />`;
    });

    // X-axis labels
    let xLabels = '';
    const labelCount = Math.min(6, s.length - 1);
    for (let k = 0; k <= labelCount; k++) {
      const idx = Math.round((k / labelCount) * (s.length - 1));
      xLabels += `<text x="${xScale(idx)}" y="${H - 7}" text-anchor="middle" fill="#8fa1bc" font-size="10">${s[idx].date.slice(0, 7)}</text>`;
    }

    container.innerHTML = `
      <svg class="chart-svg" viewBox="0 0 ${W} ${H}" preserveAspectRatio="xMidYMid meet">
        ${gridHtml}
        ${targetLine}
        ${floorLine}
        <path d="${areaPath}" fill="#10b981" fill-opacity="0.14" />
        <path d="${bufPath}" fill="none" stroke="#10b981" stroke-width="2" />
        <path d="${pricePath}" fill="none" stroke="#f7931a" stroke-opacity="0.8" stroke-width="1.6" />
        ${markersHtml}
        <line class="hover-line" x1="0" y1="${pad.top}" x2="0" y2="${H - pad.bottom}" stroke="#64748b" stroke-width="1" stroke-dasharray="3 3" visibility="hidden" />
        <rect class="hit-area" x="${pad.left}" y="${pad.top}" width="${cw}" height="${ch}" fill="transparent" />
        ${xLabels}
      </svg>
      <div class="chart-tooltip"></div>
    `;

    const svg = container.querySelector('svg');
    const hoverLine = container.querySelector('.hover-line');
    const hitArea = container.querySelector('.hit-area');
    const tooltip = container.querySelector('.chart-tooltip');

    hitArea.addEventListener('mousemove', (e) => {
      const rect = svg.getBoundingClientRect();
      const relX = ((e.clientX - rect.left) / rect.width) * W;
      const frac = Math.max(0, Math.min(1, (relX - pad.left) / cw));
      const idx = Math.round(frac * (s.length - 1));
      const pt = s[idx];
      const cx = xScale(idx);

      hoverLine.setAttribute('x1', cx);
      hoverLine.setAttribute('x2', cx);
      hoverLine.setAttribute('visibility', 'visible');

      tooltip.innerHTML = `
        <div class="tt-title">${pt.date}</div>
        <div class="tt-row"><span class="pos">Buffer Runway</span><strong>${pt.bufferMonths.toFixed(1)} mo (${fmtUsd(pt.vbBuffer)})</strong></div>
        <div class="tt-row"><span class="btc-color">BTC Price</span><strong>${fmtUsd(pt.price)}</strong></div>
      `;
      positionTooltip(container, tooltip, e.clientX, e.clientY);
    });

    hitArea.addEventListener('mouseleave', () => {
      hoverLine.setAttribute('visibility', 'hidden');
      tooltip.style.display = 'none';
    });
  }

  global.BtcBufferCharts = {
    fmtUsd,
    fmtPct,
    renderRollingChart,
    renderNetWorthChart,
    renderBufferChart
  };
})(typeof window !== 'undefined' ? window : globalThis);

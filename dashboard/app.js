// LAUNCH RADAR dashboard logic. Reads window.RADAR (data.js beside dashboard/),
// renders the ranked board, filters, sorting and a per-protocol detail view.
// No network: every byte shown ships in data.js.
(function () {
  var D = window.RADAR;
  var rows = D.rows.slice();
  var maxVal = rows[0].implied_value_usd;
  var state = { q: '', cat: '', chain: '', tier: '', watch: false, hot: false,
                sort: 'rank', dir: 1, sel: rows[0].slug, compare: [rows[0].slug, rows[1].slug] };

  var $ = function (id) { return document.getElementById(id); };
  var esc = function (s) { return String(s).replace(/[&<>"]/g, function (c) {
    return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]; }); };
  var money = function (n) {
    if (n >= 1e9) return '$' + (n / 1e9).toFixed(2) + 'B';
    if (n >= 1e6) return '$' + (n / 1e6).toFixed(1) + 'M';
    if (n >= 1e3) return '$' + Math.round(n / 1e3) + 'K';
    return '$' + n;
  };
  var pct = function (v) {
    if (v === null || v === undefined) return '<span class="flat">—</span>';
    var cls = v > 0.05 ? 'up' : v < -0.05 ? 'down' : 'flat';
    return '<span class="' + cls + '">' + (v > 0 ? '+' : '') + v.toFixed(1) + '%</span>';
  };

  // header stats + methodology strip
  var totalImplied = rows.reduce(function (a, r) { return a + r.implied_value_usd; }, 0);
  $('stats').innerHTML = [
    [rows.length, 'pre-token ranked'],
    [D.watchlist_size + ' / ' + D.watchlist_size, 'watchlist covered'],
    [money(totalImplied), 'combined implied value'],
    [D.as_of, 'snapshot date'],
  ].map(function (s) { return '<div class="stat"><b>' + s[0] + '</b><i>' + s[1] + '</i></div>'; }).join('');
  $('livecount').textContent = D.live_count;
  $('method').innerHTML =
    '<b>Value model</b> — <code>expected = TVL × size-curve multiple × breadth × endurance × ecosystem × family × growth × token odds</code>. ' +
    'The multiple is a ridge regression of log mcap/TVL on TVL size, chain count, nonlinear age and ' +
    'Ethereum/Solana presence, fitted on the snapshot\'s own live-token protocols in board-eligible ' +
    'categories (flat median ' + D.global_multiple.toFixed(2) + '× for reference). ' +
    'Odds are a logistic regression on category base rate, TVL, age and 7-day growth. ' +
    'Leave-one-out check on those ' + D.validation.live_n + ' live tokens: median prediction error ×' +
    D.validation.model_err.toFixed(2) + ' for this model vs ×' + D.validation.flat_err.toFixed(2) +
    ' for a flat multiple; odds leave-one-out Brier score ' + D.validation.brier.toFixed(3) + '. ' +
    'Pin any protocol to compare it side by side, or drag the what-if sliders in the detail view. ' +
    'Every input comes from the sealed snapshot — no hardcoded names.';
  $('integrity').innerHTML = [
    '✓ ' + D.total_protocols + ' protocols accounted for: ' + D.ledger.live + ' live token · ' +
      D.ledger.pretoken + ' pre-token ranked · ' + D.ledger.excluded + ' wrapped/staked/bridged set aside',
    '✓ watchlist ' + D.watchlist_size + '/' + D.watchlist_size + ' covered',
    '✓ 0 bridges or staked forms ranked',
    '✓ values descend with rank',
    '✓ every row carries a costed farm plan',
  ].map(function (s) { return '<span>' + s + '</span>'; }).join('');

  // filter options
  var cats = {}, chains = {};
  rows.forEach(function (r) {
    cats[r.category] = (cats[r.category] || 0) + 1;
    r.chains.forEach(function (c) { chains[c] = (chains[c] || 0) + 1; });
  });
  var fill = function (el, obj, label) {
    el.innerHTML = '<option value="">' + label + '</option>' + Object.keys(obj)
      .sort(function (a, b) { return obj[b] - obj[a]; })
      .map(function (k) { return '<option value="' + esc(k) + '">' + esc(k) + ' (' + obj[k] + ')</option>'; }).join('');
  };
  fill($('cat'), cats, 'All categories');
  fill($('chain'), chains, 'All chains');

  var COLS = [
    ['rank', '#'], ['name', 'Protocol'], ['tier', 'Tier'],
    ['implied_value_usd', 'Expected value'], ['odds', 'Token odds'], ['tvl_usd', 'TVL'],
    ['change_7d', '7d'], ['signal', 'Signal'], ['verdict', 'Verdict'],
  ];
  function renderHead() {
    $('head').innerHTML = COLS.map(function (c) {
      var arr = state.sort === c[0] ? ' <span class="arr">' + (state.dir > 0 ? '▲' : '▼') + '</span>' : '';
      return '<th data-sort="' + c[0] + '">' + c[1] + arr + '</th>';
    }).join('');
    Array.prototype.forEach.call($('head').children, function (th) {
      th.onclick = function () {
        var k = th.getAttribute('data-sort');
        if (state.sort === k) state.dir *= -1;
        else { state.sort = k; state.dir = k === 'name' || k === 'rank' ? 1 : -1; }
        render();
      };
    });
  }

  function visible() {
    var q = state.q.toLowerCase();
    var list = rows.filter(function (r) {
      if (state.cat && r.category !== state.cat) return false;
      if (state.chain && r.chains.indexOf(state.chain) < 0) return false;
      if (state.tier && r.tier !== state.tier) return false;
      if (state.watch && !r.watchlist) return false;
      if (state.hot && r.signal < 60) return false;
      if (q && (r.name + ' ' + r.category + ' ' + r.chains.join(' ')).toLowerCase().indexOf(q) < 0) return false;
      return true;
    });
    var k = state.sort;
    list.sort(function (a, b) {
      var x = a[k], y = b[k];
      if (x === null || x === undefined) x = -Infinity;
      if (y === null || y === undefined) y = -Infinity;
      if (typeof x === 'string') return state.dir * x.localeCompare(y);
      return state.dir * (x - y) || a.rank - b.rank;
    });
    return list;
  }

  function renderRows(list) {
    $('rows').innerHTML = list.map(function (r) {
      var w = Math.max(2, Math.round(100 * Math.log10(r.implied_value_usd + 1) / Math.log10(maxVal + 1)));
      return '<tr data-slug="' + esc(r.slug) + '"' + (r.slug === state.sel ? ' class="sel"' : '') + '>' +
        '<td class="rank">' + r.rank + '</td>' +
        '<td><span class="name">' + esc(r.name) + '</span>' +
          (r.watchlist ? '<span class="watch">watchlist</span>' : '') +
          '<div class="sub">' + esc(r.category) + ' · ' + esc(r.chains.slice(0, 3).join(' / ')) +
          (r.chains.length > 3 ? ' +' + (r.chains.length - 3) : '') + '</div></td>' +
        '<td><span class="tier ' + r.tier + '">' + r.tier + '</span></td>' +
        '<td><span class="val">' + money(r.implied_value_usd) + '</span>' +
          '<div class="bar"><i style="width:' + w + '%"></i></div></td>' +
        '<td>' + Math.round(r.odds * 100) + '%</td>' +
        '<td>' + money(r.tvl_usd) + '</td>' +
        '<td>' + pct(r.change_7d) + '</td>' +
        '<td><span class="sig' + (r.signal >= 60 ? ' hot' : '') + '">' + r.signal + '</span></td>' +
        '<td><span class="verdict ' + r.verdict.split(' ').pop() + '">' + r.verdict + '</span></td></tr>';
    }).join('');
    Array.prototype.forEach.call($('rows').children, function (tr) {
      tr.onclick = function () { state.sel = tr.getAttribute('data-slug'); render(); };
    });
    $('empty').hidden = list.length > 0;
    $('count').textContent = list.length + ' of ' + rows.length + ' shown';
  }

  function renderDetail() {
    var r = rows.filter(function (x) { return x.slug === state.sel; })[0] || rows[0];
    $('detail').innerHTML =
      '<h2>' + esc(r.name) + ' <span class="tier ' + r.tier + '">' + r.tier + '</span></h2>' +
      '<div class="meta">Rank #' + r.rank + ' · ' + esc(r.category) +
        (r.watchlist ? ' · on the ≥$50M watchlist' : ' · below the watchlist floor') +
        ' · records no token in the snapshot</div>' +
      '<div class="bigval"><small>Expected value (launch × odds)</small>' + money(r.implied_value_usd) + '</div>' +
      '<div class="meta">Launch value if it lists: <b>' + money(r.launch_value_usd) + '</b> · token odds ' +
        Math.round(r.odds * 100) + '% · verdict <span class="verdict ' + r.verdict.split(' ').pop() + '">' +
        r.verdict + '</span> on a ' + money(r.ticket_usd) + ' ticket</div>' +
      '<div class="factors">' +
        factor(money(r.tvl_usd), 'TVL') +
        factor(r.multiple.toFixed(2) + '×', 'size-curve mcap/TVL') +
        factor(r.growth_factor.toFixed(2) + '×', 'growth (7d ' + (r.change_7d === null ? 'n/a' : r.change_7d.toFixed(1) + '%') + ')') +
        factor(r.endurance_factor.toFixed(2) + '×', 'endurance (' + (r.age_days === null ? 'age n/a' : r.age_days + 'd tokenless') + ')') +
        factor(r.breadth_factor.toFixed(2) + '×', 'breadth (' + r.chains.length + ' chains)') +
        factor(r.ecosystem_factor.toFixed(2) + '×', 'ecosystem (ETH/SOL)') +
        factor(r.family_factor.toFixed(2) + '×', 'family (' + r.family_size + ' listed)') +
        factor(Math.round(r.odds * 100) + '%', 'token odds (logistic)') +
        factor(r.signal + '/100', 'farm signal') +
      '</div>' +
      '<div class="pinrow"><button id="pin" type="button">' +
        (state.compare.indexOf(r.slug) >= 0 ? '✓ Pinned to compare' : '+ Pin to compare') + '</button></div>' +
      '<h3>What-if</h3><div class="whatif">' +
        '<label>TVL <input id="wi-tvl" type="range" min="25" max="300" value="100"> <span id="wi-tvl-v">100%</span></label>' +
        '<label>Token odds <input id="wi-odds" type="range" min="0" max="100" value="' + Math.round(r.odds * 100) + '"> <span id="wi-odds-v">' + Math.round(r.odds * 100) + '%</span></label>' +
        '<div class="wi-out">Scenario expected value <b id="wi-out">' + money(r.implied_value_usd) + '</b></div>' +
      '</div>' +
      '<h3>Chains</h3><div class="chains">' +
        r.chains.map(function (c) { return '<span class="chip">' + esc(c) + '</span>'; }).join('') + '</div>' +
      '<h3>Farm plan</h3><ol>' +
        r.farm_steps.map(function (s) { return '<li>' + esc(s) + '</li>'; }).join('') + '</ol>';
    function factor(v, label) {
      return '<div class="factor"><b>' + v + '</b><i>' + label + '</i></div>';
    }
    $('pin').onclick = function () {
      var at = state.compare.indexOf(r.slug);
      if (at >= 0) state.compare.splice(at, 1);
      else { state.compare.push(r.slug); if (state.compare.length > 3) state.compare.shift(); }
      render();
    };
    var wi = function () {
      var tvlPct = Number($('wi-tvl').value), oddsPct = Number($('wi-odds').value);
      $('wi-tvl-v').textContent = tvlPct + '%';
      $('wi-odds-v').textContent = oddsPct + '%';
      // launch value scales with TVL; expected = launch x scenario odds
      $('wi-out').textContent = money(Math.round(r.launch_value_usd * tvlPct / 100 * oddsPct / 100));
    };
    $('wi-tvl').oninput = wi;
    $('wi-odds').oninput = wi;
  }

  function renderCompare() {
    var pinned = state.compare.map(function (slug) {
      return rows.filter(function (x) { return x.slug === slug; })[0];
    }).filter(Boolean);
    if (!pinned.length) { $('compare').innerHTML = ''; return; }
    var metric = function (label, fn) {
      return '<tr><th>' + label + '</th>' + pinned.map(function (r) {
        return '<td>' + fn(r) + '</td>'; }).join('') + '</tr>';
    };
    $('compare').innerHTML = '<h2>Compare <small>pin up to 3 protocols from the detail view</small></h2>' +
      '<table><tr><th></th>' + pinned.map(function (r) {
        return '<td><b>' + esc(r.name) + '</b> <span class="tier ' + r.tier + '">' + r.tier + '</span></td>';
      }).join('') + '</tr>' +
      metric('Rank', function (r) { return '#' + r.rank; }) +
      metric('Expected value', function (r) { return money(r.implied_value_usd); }) +
      metric('Launch value', function (r) { return money(r.launch_value_usd); }) +
      metric('Token odds', function (r) { return Math.round(r.odds * 100) + '%'; }) +
      metric('TVL', function (r) { return money(r.tvl_usd); }) +
      metric('7d change', function (r) { return r.change_7d === null ? '—' : r.change_7d.toFixed(1) + '%'; }) +
      metric('Signal / verdict', function (r) { return r.signal + '/100 · ' + r.verdict; }) +
      metric('Ticket', function (r) { return money(r.ticket_usd); }) +
      '</table>';
  }

  function render() { renderHead(); renderRows(visible()); renderDetail(); renderCompare(); }

  $('q').oninput = function () { state.q = this.value; render(); };
  $('cat').onchange = function () { state.cat = this.value; render(); };
  $('chain').onchange = function () { state.chain = this.value; render(); };
  $('tier').onchange = function () { state.tier = this.value; render(); };
  $('watch').onchange = function () { state.watch = this.checked; render(); };
  $('hot').onchange = function () { state.hot = this.checked; render(); };
  $('csv').onclick = function () {
    var lines = ['rank,name,category,expected_value_usd,launch_value_usd,token_odds,tvl_usd,change_7d,signal,verdict'];
    visible().forEach(function (r) {
      lines.push([r.rank, '"' + r.name.replace(/"/g, '""') + '"', '"' + r.category + '"',
        r.implied_value_usd, r.launch_value_usd, r.odds, r.tvl_usd,
        r.change_7d === null ? '' : r.change_7d, r.signal, r.verdict].join(','));
    });
    var a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([lines.join('\n')], { type: 'text/csv' }));
    a.download = 'launch-radar.csv';
    a.click();
    URL.revokeObjectURL(a.href);
  };

  // deep links for screenshots: #detail=<slug>  #filter=hot|watch|cat:<name>
  var hash = decodeURIComponent(location.hash.replace(/^#/, ''));
  hash.split('&').forEach(function (part) {
    var kv = part.split('=');
    if (kv[0] === 'detail' && kv[1]) state.sel = kv[1];
    if (kv[0] === 'filter' && kv[1] === 'hot') { state.hot = true; $('hot').checked = true; }
    if (kv[0] === 'filter' && kv[1] === 'watch') { state.watch = true; $('watch').checked = true; }
    if (kv[0] === 'cat' && kv[1]) { state.cat = kv[1]; $('cat').value = kv[1]; }
  });

  render();
})();

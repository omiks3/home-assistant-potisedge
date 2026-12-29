/**
 * The add-on's own web page.
 *
 * It shows the inverter's settings - the ones whose meaning is known by name,
 * and the whole of the dongle's settings block by register - and it lets them
 * be changed.  The readings come with it, so the page can be watched while
 * the settings are changed.
 *
 * It is also the way to change something whose address is not known yet: any
 * register in the settings blocks can be written by its number.
 */
import http from 'node:http';
import {
  GRID_PARAMETERS,
  SETTINGS,
  SETTINGS_BLOCK,
  SLOTS,
  isWritable,
  optionText,
  registerToTime,
  settingByAddress,
  settingByName,
  settingDisplayValue,
} from './control';

export interface WebUiOptions {
  /** the port to listen on */
  port: number;
  /** the last poll's registers */
  registers: () => Map<number, number>;
  /** write a setting, by name or by address */
  write: (
    target: string,
    value: number,
  ) => Promise<{ok: boolean; error?: string; value?: number}>;
}

/** The settings, ready for the page. */
function settingsJson(registers: Map<number, number>) {
  const named = Object.entries(SETTINGS).map(([name, setting]) => {
    const raw = registers.get(setting.address) ?? null;
    const value =
      raw === null
        ? null
        : setting.time === true
          ? raw
          : settingDisplayValue(setting, raw);
    return {
      name,
      label: setting.name,
      address: setting.address,
      unit: setting.unit ?? '',
      min: setting.min,
      max: setting.max,
      step: setting.step,
      time: setting.time ?? false,
      switch: setting.switch ?? false,
      icon: setting.icon ?? '',
      options: setting.options ?? null,
      optionValues: setting.optionValues ?? null,
      // the time/option as it is written, so the page does not have to know
      // how the inverter packs it
      timeText:
        setting.time === true && raw !== null
          ? registerToTime(setting.timeFormat ?? 'hhmm', raw)
          : null,
      optionText:
        setting.options && raw !== null ? optionText(setting, raw) : null,
      note: setting.note ?? '',
      value,
    };
  });
  const readOnly = GRID_PARAMETERS.map((parameter) => ({
    name: parameter.name,
    label: parameter.note,
    address: parameter.address,
    unit: parameter.unit,
    value: registers.get(parameter.address) ?? null,
    readOnly: true,
  }));
  const block: Array<{address: number; value: number | null}> = [];
  for (let i = 0; i < SETTINGS_BLOCK.count; i++) {
    const address = SETTINGS_BLOCK.base + i;
    const value = registers.get(address);
    if (value !== undefined) block.push({address, value});
  }
  return {
    named,
    readOnly,
    block,
    slots: SLOTS.map((slot) => ({
      index: slot.index,
      kind: slot.kind,
      powerHigh: slot.powerHigh,
      power: slot.power,
      endSoc: slot.endSoc,
      endVoltage: slot.endVoltage,
      values: [slot.power, slot.endSoc, slot.endVoltage, slot.powerHigh].map(
        (address) => registers.get(address) ?? null,
      ),
    })),
  };
}

/** The page.  No outside anything, so it works with no internet. */
function page(): string {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>PotisEdge</title>
<style>
  :root {
    color-scheme: light dark;
    --bg: #f4f5f7;
    --card: #ffffff;
    --text: #1b1f24;
    --muted: #6b7280;
    --line: #e3e6ea;
    --accent: #2563eb;
    --ok: #15803d;
    --bad: #b91c1c;
    --input: #f7f8fa;
  }
  @media (prefers-color-scheme: dark) {
    :root {
      --bg: #0f1217;
      --card: #181c23;
      --text: #e7e9ee;
      --muted: #8b93a3;
      --line: #2a303b;
      --accent: #5b8dff;
      --ok: #4ade80;
      --bad: #f87171;
      --input: #11151b;
    }
  }
  * { box-sizing: border-box; }
  body {
    font-family: system-ui, -apple-system, "Segoe UI", sans-serif;
    background: var(--bg);
    color: var(--text);
    margin: 0;
    padding: 1.25rem 1rem 3rem;
    font-size: 15px;
    line-height: 1.45;
  }
  .wrap { max-width: 78rem; margin: 0 auto; }
  header {
    display: flex; align-items: baseline; gap: .75rem; flex-wrap: wrap;
    margin: 0 .25rem 1rem;
  }
  h1 { font-size: 1.35rem; margin: 0; letter-spacing: -.01em; }
  #status { color: var(--muted); font-size: .85rem; }
  h2 {
    font-size: .82rem; text-transform: uppercase; letter-spacing: .07em;
    color: var(--muted); font-weight: 650; margin: 1.6rem .25rem .55rem;
  }
  .card {
    background: var(--card); border: 1px solid var(--line);
    border-radius: 12px; overflow: hidden;
  }
  table { border-collapse: collapse; width: 100%; }
  th, td { text-align: left; padding: .55rem .8rem; }
  thead th {
    font-size: .75rem; text-transform: uppercase; letter-spacing: .05em;
    color: var(--muted); font-weight: 600;
    border-bottom: 1px solid var(--line); background: var(--card);
    position: sticky; top: 0; z-index: 1;
  }
  tbody tr + tr td { border-top: 1px solid var(--line); }
  tbody tr:hover td { background: color-mix(in srgb, var(--accent) 4%, transparent); }
  td.num, th.num { text-align: right; font-variant-numeric: tabular-nums;
                   white-space: nowrap; }
  .mono { font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
          font-size: .85em; color: var(--muted); }
  .label { font-weight: 550; }
  .sub { color: var(--muted); font-size: .8rem; margin-top: .1rem; }
  .unit { color: var(--muted); font-size: .85em; margin-left: .15rem; }
  .row { display: flex; gap: .4rem; align-items: center; justify-content: flex-end; }
  input, select {
    font: inherit; color: var(--text); background: var(--input);
    border: 1px solid var(--line); border-radius: 7px;
    padding: .35rem .5rem; width: 6.5rem; text-align: right;
    font-variant-numeric: tabular-nums;
    transition: border-color .12s, box-shadow .12s;
  }
  input:focus {
    outline: none; border-color: var(--accent);
    box-shadow: 0 0 0 3px color-mix(in srgb, var(--accent) 22%, transparent);
  }
  button {
    font: inherit; font-weight: 550; font-size: .88rem;
    color: #fff; background: var(--accent); border: 0;
    border-radius: 7px; padding: .35rem .75rem; cursor: pointer;
    transition: opacity .12s;
  }
  button:hover { opacity: .88; }
  button:disabled { opacity: .5; cursor: default; }
  button.ghost {
    background: transparent; color: var(--text);
    border: 1px solid var(--line);
  }
  .toggle {
    display: inline-flex; align-items: center; gap: .45rem;
    background: transparent; color: var(--muted);
    border: 1px solid var(--line); border-radius: 999px;
    padding: .25rem .6rem .25rem .4rem; font-weight: 500;
  }
  .toggle .dot {
    width: .95rem; height: .95rem; border-radius: 50%;
    background: var(--line); transition: background .15s;
  }
  .toggle.on { color: var(--text); border-color: color-mix(in srgb, var(--ok) 45%, var(--line)); }
  .toggle.on .dot { background: var(--ok); }
  .result { font-size: .78rem; margin-left: .4rem; min-width: 3.5rem; }
  .ok { color: var(--ok); } .bad { color: var(--bad); }
  form#raw { display: flex; gap: .5rem; flex-wrap: wrap; align-items: center;
             padding: .8rem; }
  form#raw input { width: 8rem; text-align: left; }
  .grid {
    display: grid; grid-template-columns: repeat(auto-fill, minmax(8.5rem, 1fr));
  }
  .grid .cell {
    display: flex; justify-content: space-between; gap: .5rem;
    padding: .35rem .8rem; border-bottom: 1px solid var(--line);
    font-variant-numeric: tabular-nums;
  }
  .grid .cell:nth-child(odd) { border-right: 1px solid var(--line); }
  .slotcount { color: var(--muted); font-size: .8rem; }
  @media (max-width: 640px) {
    td.num, th.num { display: none; }
    input { width: 5.5rem; }
  }
</style>
</head>
<body>
<div class="wrap">
<header>
  <h1>PotisEdge inverter</h1>
  <span id="status">Loading...</span>
</header>

<h2>Settings</h2>
<div class="card">
  <table id="settings">
    <thead><tr><th>Setting</th><th class="num">Register</th><th class="num">Value</th><th></th></tr></thead>
    <tbody></tbody>
  </table>
</div>

<h2>The time-based control slots</h2>
<div class="card">
  <table id="slots">
    <thead><tr><th>Slot</th><th class="num">Power (W)</th><th class="num">End SOC (%)</th>
      <th class="num">End voltage (0.1 V)</th><th class="num">Power high word</th></tr></thead>
    <tbody></tbody>
  </table>
</div>

<h2>Any register</h2>
<div class="card">
  <p class="sub" style="margin:.8rem .8rem 0">
    The dongle's settings block is 0x5014-0x50DB; the time-based control is
    0x2168-0x2180. A register the inverter does not know will be refused.
  </p>
  <form id="raw">
    <input id="rawaddr" placeholder="0x5014">
    <input id="rawvalue" placeholder="value">
    <button type="submit">Write</button>
    <span id="rawresult" class="result"></span>
  </form>
</div>

<h2>The whole settings block <span class="slotcount" id="blockcount"></span></h2>
<div class="card">
  <div class="grid" id="block"></div>
</div>
</div>
<script>
(function () {
  var $ = function (s) { return document.querySelector(s); };
  function hex(n) { return '0x' + n.toString(16).toUpperCase().padStart(4, '0'); }
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return {'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'}[c];
    });
  }
  var built = false;
  var rows = {};       // setting name -> { valueEl, input, resultEl, toggleEl, meta }
  var slotCells = [];  // [td, td, td, td] per slot
  var roCells = [];    // the read-only value spans
  var blockCells = {}; // address -> span
  var latest = null;

  function build(data) {
    var body = $('#settings tbody');
    data.named.forEach(function (s) {
      var tr = document.createElement('tr');
      var nameTd = document.createElement('td');
      nameTd.innerHTML = '<div class="label">' + esc(s.label) + '</div>' +
        (s.note ? '<div class="sub">' + esc(s.note) + '</div>' : '');
      var regTd = document.createElement('td');
      regTd.className = 'num mono';
      regTd.textContent = hex(s.address);
      var valTd = document.createElement('td');
      valTd.className = 'num';
      var valueSpan = document.createElement('span');
      valTd.appendChild(valueSpan);
      if (s.unit) {
        var u = document.createElement('span');
        u.className = 'unit'; u.textContent = s.unit;
        valTd.appendChild(u);
      }
      var setTd = document.createElement('td');
      var row = { valueEl: valueSpan, meta: s };
      if (s.switch) {
        var tog = document.createElement('button');
        tog.type = 'button';
        tog.className = 'toggle';
        tog.innerHTML = '<span class="dot"></span><span class="togtext"></span>';
        tog.onclick = function () {
          var want = row.on ? 0 : 1;
          tog.disabled = true;
          write(s.name, want).then(function (res) {
            tog.disabled = false;
            if (!res.ok) showResult(row, res.error, false);
            refresh();
          });
        };
        row.toggleEl = tog;
        row.togText = tog.querySelector('.togtext');
        setTd.appendChild(tog);
      } else {
        var input;
        if (s.options) {
          input = document.createElement('select');
          var optionValues = s.optionValues ||
            s.options.map(function (_, index) { return index; });
          s.options.forEach(function (label, index) {
            var option = document.createElement('option');
            option.value = String(optionValues[index]);
            option.textContent = label;
            input.appendChild(option);
          });
          input.addEventListener('change', function () { input.dataset.dirty = '1'; });
        } else {
          input = document.createElement('input');
          input.type = 'text';
          input.placeholder = s.time ? 'HH:MM' : '';
          input.inputMode = s.time ? 'numeric' : 'decimal';
          input.addEventListener('input', function () { input.dataset.dirty = '1'; });
          input.addEventListener('keydown', function (e) {
            if (e.key === 'Enter') { e.preventDefault(); doWrite(row); }
          });
        }
        var btn = document.createElement('button');
        btn.type = 'button';
        btn.textContent = 'Write';
        btn.onclick = function () { doWrite(row); };
        var res = document.createElement('span');
        res.className = 'result';
        row.input = input;
        row.button = btn;
        row.resultEl = res;
        var wrap = document.createElement('span');
        wrap.className = 'row';
        wrap.appendChild(input); wrap.appendChild(btn); wrap.appendChild(res);
        setTd.appendChild(wrap);
      }
      tr.appendChild(nameTd); tr.appendChild(regTd); tr.appendChild(valTd); tr.appendChild(setTd);
      body.appendChild(tr);
      rows[s.name] = row;
    });

    // read-only grid parameters
    data.readOnly.forEach(function (s) {
      var tr = document.createElement('tr');
      tr.innerHTML = '<td><div class="label">' + esc(s.label) + '</div></td>' +
        '<td class="num mono">' + hex(s.address) + '</td>' +
        '<td class="num"><span class="roval"></span><span class="unit">' +
        esc(s.unit) + '</span></td>' +
        '<td class="num sub">read only</td>';
      body.appendChild(tr);
      roCells.push(tr.querySelector('.roval'));
    });

    // slots
    var slotsBody = $('#slots tbody');
    data.slots.forEach(function (s) {
      var tr = document.createElement('tr');
      var what = s.kind === 'charge' ? 'Charge' : 'Discharge';
      tr.innerHTML = '<td class="label">' + what + ' ' + s.index + '</td>' +
        '<td class="num"></td><td class="num"></td>' +
        '<td class="num"></td><td class="num"></td>';
      var tds = tr.querySelectorAll('td');
      slotCells.push(tds);
      slotsBody.appendChild(tr);
    });

    // block
    var grid = $('#block');
    data.block.forEach(function (r) {
      var cell = document.createElement('div');
      cell.className = 'cell';
      var a = document.createElement('span'); a.className = 'mono'; a.textContent = hex(r.address);
      var v = document.createElement('span'); v.textContent = r.value;
      cell.appendChild(a); cell.appendChild(v);
      grid.appendChild(cell);
      blockCells[r.address] = v;
    });
    built = true;
  }

  function showResult(row, text, ok) {
    if (!row.resultEl) return;
    row.resultEl.textContent = text;
    row.resultEl.className = 'result ' + (ok ? 'ok' : 'bad');
  }

  function doWrite(row) {
    var s = row.meta;
    var raw = row.input.value.trim();
    if (s.time) raw = raw.replace(':', '');
    var value = Number(raw);
    if (raw === '' || !isFinite(value)) {
      showResult(row, 'not a number', false);
      return;
    }
    row.button.disabled = true;
    write(s.name, value).then(function (res) {
      row.button.disabled = false;
      if (res.ok) {
        delete row.input.dataset.dirty;
        showResult(row, 'written', true);
      } else {
        showResult(row, res.error || 'failed', false);
      }
      refresh();
    });
  }

  function apply(data) {
    latest = data;
    if (!built) build(data);
    data.named.forEach(function (s) {
      var row = rows[s.name];
      if (!row) return;
      var shown = s.time
        ? (s.timeText || '')
        : s.options
          ? (s.optionText || '')
          : (s.value == null ? '' : String(s.value));
      if (s.switch) {
        row.on = !!s.value;
        row.toggleEl.classList.toggle('on', row.on);
        row.togText.textContent = row.on ? 'on' : 'off';
        row.valueEl.textContent = row.on ? 'on' : 'off';
      } else {
        row.valueEl.textContent = shown;
        var editing = document.activeElement === row.input;
        if (!editing && row.input.dataset.dirty !== '1') {
          if (s.options) {
            if (row.input.value !== String(s.value ?? 0)) {
              row.input.value = String(s.value ?? 0);
            }
          } else if (row.input.value !== shown) {
            row.input.value = shown;
          }
        }
      }
    });
    data.readOnly.forEach(function (s, i) {
      var cell = roCells[i];
      if (!cell) return;
      var shown = s.value == null ? '' : String(s.value);
      if (cell.textContent !== shown) cell.textContent = shown;
    });
    data.slots.forEach(function (s, i) {
      var tds = slotCells[i];
      if (!tds) return;
      var regs = [s.power, s.endSoc, s.endVoltage, s.powerHigh];
      for (var c = 0; c < 4; c++) {
        tds[c + 1].innerHTML = esc(s.values[c]) +
          ' <span class="mono">' + hex(regs[c]) + '</span>';
      }
    });
    data.block.forEach(function (r) {
      var v = blockCells[r.address];
      if (v && v.textContent !== String(r.value)) v.textContent = r.value;
    });
    $('#blockcount').textContent = '(' + data.block.length + ' registers)';
    $('#status').textContent = 'Updated ' + new Date().toLocaleTimeString() +
      ' - ' + data.named.length + ' settings';
  }

  function write(target, value) {
    return fetch('/api/set', {
      method: 'POST',
      headers: {'Content-Type': 'application/json'},
      body: JSON.stringify({target: target, value: value}),
    }).then(function (r) { return r.json(); }).catch(function (e) {
      return {ok: false, error: String(e)};
    });
  }

  function refresh() {
    return fetch('/api/settings').then(function (r) { return r.json(); })
      .then(apply).catch(function () {
        $('#status').textContent = 'the add-on is not answering';
      });
  }

  $('#raw').onsubmit = function (e) {
    e.preventDefault();
    var target = $('#rawaddr').value.trim();
    var value = Number($('#rawvalue').value);
    var out = $('#rawresult');
    write(target, value).then(function (res) {
      out.textContent = res.ok ? 'written' : (res.error || 'failed');
      out.className = 'result ' + (res.ok ? 'ok' : 'bad');
      refresh();
    });
  };

  refresh();
  setInterval(refresh, 8000);
})();
</script>
</body>
</html>`;
}

/**
 * Start the web server.
 */
export function startWebUi(options: WebUiOptions): http.Server {
  const server = http.createServer((request, response) => {
    const url = new URL(request.url ?? '/', 'http://localhost');
    if (request.method === 'GET' && url.pathname === '/') {
      response.writeHead(200, {'Content-Type': 'text/html; charset=utf-8'});
      response.end(page());
      return;
    }
    if (request.method === 'GET' && url.pathname === '/api/settings') {
      response.writeHead(200, {'Content-Type': 'application/json'});
      response.end(JSON.stringify(settingsJson(options.registers())));
      return;
    }
    if (request.method === 'POST' && url.pathname === '/api/set') {
      const chunks: Buffer[] = [];
      request.on('data', (chunk) => chunks.push(chunk));
      request.on('end', () => {
        void (async () => {
          let result: {ok: boolean; error?: string; value?: number};
          try {
            const body = JSON.parse(Buffer.concat(chunks).toString());
            const target = String(body.target ?? '').trim();
            const value = Number(body.value);
            if (!target) throw new Error('no setting was named');
            if (!Number.isFinite(value)) throw new Error('the value is not a number');
            result = await options.write(target, value);
          } catch (error) {
            result = {
              ok: false,
              error: error instanceof Error ? error.message : String(error),
            };
          }
          response.writeHead(result.ok ? 200 : 400, {
            'Content-Type': 'application/json',
          });
          response.end(JSON.stringify(result));
        })();
      });
      return;
    }
    response.writeHead(404, {'Content-Type': 'text/plain'});
    response.end('not found');
  });
  server.listen(options.port, '0.0.0.0', () => {
    console.log(`the web page is on port ${options.port}`);
  });
  return server;
}

/**
 * Work out what a setting name or address means, and what the inverter will
 * take.
 */
function isClockTime(value: number): boolean {
  if (!Number.isInteger(value) || value < 0 || value > 2359) return false;
  const minute = value % 100;
  const hour = Math.floor(value / 100);
  return hour <= 23 && minute <= 59;
}

export function checkTarget(target: string, value: number): {
  address?: number;
  error?: string;
} {
  const named = settingByName(target);
  if (named) {
    // even a setting we know by name may not be one that may be written -
    // the grid protection parameters are read only, and the command channel
    // and the web page both have to refuse them
    if (!isWritable(named.address)) {
      return {error: `${addressToHex(named.address)} may not be written`};
    }
    if (named.min !== undefined && value < named.min) {
      return {error: `${named.name} cannot be below ${named.min}`};
    }
    if (named.max !== undefined && value > named.max) {
      return {error: `${named.name} cannot be above ${named.max}`};
    }
    if (named.time === true && !isClockTime(value)) {
      return {error: `${named.name} is not a valid HHMM time`};
    }
    if (
      named.options &&
      named.optionValues &&
      !named.optionValues.includes(value)
    ) {
      return {
        error: `${named.name} must be one of ${named.optionValues.join(', ')}`,
      };
    }
    return {address: named.address};
  }
  let address: number | undefined;
  if (/^0x[0-9a-f]+$/i.test(target)) address = parseInt(target, 16);
  else if (/^\d+$/.test(target)) address = parseInt(target, 10);
  if (address === undefined) {
    return {error: `there is no setting called "${target}"`};
  }
  if (!isWritable(address)) {
    return {error: `${addressToHex(address)} may not be written`};
  }
  const known = settingByAddress(address);
  if (known?.min !== undefined && value < known.min) {
    return {error: `${known.name} cannot be below ${known.min}`};
  }
  if (known?.max !== undefined && value > known.max) {
    return {error: `${known.name} cannot be above ${known.max}`};
  }
  if (known?.time === true && !isClockTime(value)) {
    return {error: `${known.name} is not a valid HHMM time`};
  }
  if (
    known?.options &&
    known.optionValues &&
    !known.optionValues.includes(value)
  ) {
    return {
      error: `${known.name} must be one of ${known.optionValues.join(', ')}`,
    };
  }
  return {address};
}

function addressToHex(address: number): string {
  return `0x${address.toString(16).toUpperCase().padStart(4, '0')}`;
}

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
  registerToTime,
  settingByAddress,
  settingByName,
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
    const value = registers.get(setting.address) ?? null;
    return {
      name,
      label: setting.name,
      address: setting.address,
      unit: setting.unit ?? '',
      min: setting.min,
      max: setting.max,
      step: setting.step,
      time: setting.time ?? false,
      // the time as it is written, so the page does not have to know how the
      // inverter packs it
      timeText:
        setting.time === true && value !== null
          ? registerToTime(setting.timeFormat ?? 'hhmm', value)
          : null,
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
      power: slot.power,
      endSoc: slot.endSoc,
      extra: slot.extra,
      flag: slot.flag,
      values: [slot.power, slot.endSoc, slot.extra, slot.flag].map(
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
  :root { color-scheme: light dark; }
  body { font-family: system-ui, sans-serif; margin: 0; padding: 1rem;
         max-width: 60rem; }
  h1 { font-size: 1.3rem; margin: 0 0 1rem; }
  h2 { font-size: 1.05rem; margin: 1.5rem 0 .5rem; }
  table { border-collapse: collapse; width: 100%; }
  th, td { text-align: left; padding: .3rem .5rem; border-bottom: 1px solid #8884; }
  th { font-weight: 600; }
  td.num { text-align: right; font-variant-numeric: tabular-nums; }
  input { width: 6rem; padding: .2rem .3rem; }
  button { padding: .2rem .6rem; }
  .note { opacity: .7; font-size: .85rem; }
  .ok { color: #2a7; } .bad { color: #c44; }
</style>
</head>
<body>
<h1>PotisEdge inverter</h1>
<div id="status" class="note">Loading...</div>
<h2>Settings</h2>
<table id="settings"><tbody></tbody></table>
<h2>The time-based control slots</h2>
<p class="note">Each slot is four registers: the power, the SOC to stop at, and
two more whose meaning is not known yet.</p>
<table id="slots"><tbody></tbody></table>
<h2>Any register</h2>
<p class="note">The whole of the dongle's settings block is 0x5014-0x50DB and the
time-based control is 0x2169-0x2180. Writing a register the inverter does not
know will be refused by it.</p>
<form id="raw">
  <input id="rawaddr" placeholder="0x5014" size="8">
  <input id="rawvalue" placeholder="value" size="8">
  <button type="submit">Write</button>
  <span id="rawresult" class="note"></span>
</form>
<h2>The whole settings block</h2>
<table id="block"><tbody></tbody></table>
<script>
const $ = (s) => document.querySelector(s);
const hex = (n) => '0x' + n.toString(16).toUpperCase().padStart(4, '0');
let settings = null;

async function refresh() {
  const data = await (await fetch('/api/settings')).json();
  settings = data;
  const body = $('#settings tbody');
  body.innerHTML = '';
  body.insertAdjacentHTML('beforeend',
    '<tr><th>Setting</th><th>Register</th><th>Value</th><th>Set</th></tr>');
  for (const s of data.named) {
    const id = 'set-' + s.name;
    const shown = s.time ? (s.timeText ?? '') : (s.value ?? '');
    body.insertAdjacentHTML('beforeend',
      '<tr><td>' + s.label + '<div class="note">' + s.note + '</div></td>' +
      '<td class="num">' + hex(s.address) + '</td>' +
      '<td class="num" id="' + id + '-value">' + shown + '</td>' +
      '<td><input id="' + id + '" value="' + shown + '"' +
      (s.time ? ' placeholder="HH:MM"' : (s.min !== undefined ? ' min="' + s.min + '" max="' + s.max + '" step="' + (s.step || 1) + '"' : '')) +
      '> <button data-name="' + s.name + '">Write</button>' +
      '<span class="note" id="' + id + '-result"></span></td></tr>');
  }
  for (const s of data.readOnly) {
    body.insertAdjacentHTML('beforeend',
      '<tr><td>' + s.label + '</td><td class="num">' + hex(s.address) + '</td>' +
      '<td class="num">' + (s.value ?? '') + ' ' + s.unit + '</td>' +
      '<td class="note">read only</td></tr>');
  }
  for (const b of document.querySelectorAll('#settings button')) {
    b.onclick = async () => {
      const name = b.dataset.name;
      const input = document.getElementById('set-' + name);
      const value = settings.named.find((s) => s.name === name);
      let raw = input.value.trim();
      if (value.time) raw = raw.replace(':', '');
      const res = await write(name, Number(raw));
      const span = document.getElementById('set-' + name + '-result');
      span.textContent = res.ok ? 'written' : res.error;
      span.className = res.ok ? 'ok' : 'bad';
      setTimeout(refresh, 500);
    };
  }
  const block = $('#block tbody');
  block.innerHTML = '';
  block.insertAdjacentHTML('beforeend',
    '<tr><th>Register</th><th>Value</th></tr>');
  for (const r of data.block) {
    block.insertAdjacentHTML('beforeend',
      '<tr><td class="num">' + hex(r.address) + '</td>' +
      '<td class="num">' + r.value + '</td></tr>');
  }
  const slots = $('#slots tbody');
  slots.innerHTML = '';
  slots.insertAdjacentHTML('beforeend',
    '<tr><th>Slot</th><th>Power</th><th>End SOC</th>' +
    '<th>Register</th><th>Register</th></tr>');
  for (const s of data.slots) {
    const what = s.kind === 'charge' ? 'Charge' : 'Discharge';
    slots.insertAdjacentHTML('beforeend',
      '<tr><td>' + what + ' ' + s.index + '</td>' +
      '<td class="num">' + s.values[0] + ' <span class="note">' + hex(s.power) + '</span></td>' +
      '<td class="num">' + s.values[1] + ' <span class="note">' + hex(s.endSoc) + '</span></td>' +
      '<td class="num">' + s.values[2] + ' <span class="note">' + hex(s.extra) + '</span></td>' +
      '<td class="num">' + s.values[3] + ' <span class="note">' + hex(s.flag) + '</span></td></tr>');
  }
  $('#status').textContent =
    'Updated ' + new Date().toLocaleTimeString() +
    ' - ' + data.named.length + ' settings, ' + data.block.length + ' registers';
}

async function write(target, value) {
  const res = await fetch('/api/set', {
    method: 'POST',
    headers: {'Content-Type': 'application/json'},
    body: JSON.stringify({target, value}),
  });
  return await res.json();
}

$('#raw').onsubmit = async (e) => {
  e.preventDefault();
  const target = $('#rawaddr').value.trim();
  const value = Number($('#rawvalue').value);
  const res = await write(target, value);
  $('#rawresult').textContent = res.ok ? 'written' : res.error;
  $('#rawresult').className = res.ok ? 'ok' : 'bad';
  setTimeout(refresh, 500);
};

refresh();
setInterval(refresh, 5000);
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
  return {address};
}

function addressToHex(address: number): string {
  return `0x${address.toString(16).toUpperCase().padStart(4, '0')}`;
}

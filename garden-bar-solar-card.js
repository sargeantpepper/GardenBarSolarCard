/*
 * Garden Bar Solar Card for Home Assistant
 *
 * An animated picture of the garden bar's off-grid system:
 * Victron SmartSolar -> 12 V LiFePO4 battery (BLE BMS) -> Eco-Worthy inverter -> bar.
 *
 * Pick the three devices and the card finds their sensors. Any single entity can be
 * set by hand under `entities:` and wins over the device.
 *
 * The solar, battery and inverter figures are what the sensors report. Time left is
 * worked out by the card from stored energy and battery power.
 */

const CARD_VERSION = "1.2.0";

const DEFAULTS = {
  title: "Garden bar",
  sign: "GARDEN BAR", // text on the sign on the back wall
  solar_device: "",
  battery_device: "",
  inverter_device: "",
  lights_switch: "", // optional plug or switch for the garden lights, powered by the inverter
  lights_name: "Garden lights",
  auto_entity: "", // optional input_boolean / automation for automatic switching
  loads: [], // optional power sensors, switches or lights to list underneath
  weather: "", // optional weather entity, for the sky
  low_soc: 20, // % where the battery counts as low
  restore_soc: 50, // % where the inverter may come back on
  low_voltage: 12, // used only when there is no charge level
  cold_temp: 2, // °C; LiFePO4 must not be charged below freezing
  solar_peak: 0, // W of panels, 0 = don't show a percentage
  inverter_max: 1100, // W
  battery_invert: false, // true if your BMS shows charging as negative
  confirm_switch: true,
  animate: true,
  background_opacity: 100,
  glass_background: false,
  card_background: "",
  entities: {},
};

// How each entity is found on its device. h = id + translation key + name, lower case.
const FIND = {
  solar: {
    solar_power: (e) => e.dc === "power" && !e.diag,
    solar_today: (e) => e.dom === "sensor" && /yield.?today/.test(e.h),
    solar_total: (e) => e.dom === "sensor" && /total.?yield|yield.?total/.test(e.h),
    charge_stage: (e) => e.dom === "sensor" && /charge.?(state|stage)/.test(e.h),
    charger_error: (e) => e.dom === "sensor" && /charger.?error/.test(e.h),
  },
  battery: {
    soc: (e) => e.dom === "sensor" && e.dc === "battery" && !e.diag,
    battery_voltage: (e) => e.dc === "voltage" && !e.diag && !/cell|delta/.test(e.h),
    battery_current: (e) => e.dc === "current" && !e.diag,
    battery_power: (e) => e.dc === "power" && !e.diag,
    battery_temp: (e) => e.dc === "temperature" && !e.diag,
    stored_energy: (e) => e.dom === "sensor" && (e.dc === "energy_storage" || /stored.?energy/.test(e.h)),
    battery_cycles: (e) => e.dom === "sensor" && /cycles/.test(e.h),
    cell_delta: (e) => e.dom === "sensor" && /delta/.test(e.h),
    battery_problem: (e) => e.dom === "binary_sensor" && e.dc === "problem",
  },
  inverter: {
    inverter_running: (e) => e.dom === "binary_sensor" && /inverter.?running/.test(e.h),
    inverter_power: (e) => e.dom === "sensor" && /inverter.?output.?power/.test(e.h),
    ac_voltage: (e) => e.dom === "sensor" && /inverter.?ac.?voltage/.test(e.h),
    inverter_battery_voltage: (e) => e.dom === "sensor" && /inverter.?battery.?voltage/.test(e.h),
    inverter_switch: (e) => e.dom === "switch" && /inverter/.test(e.h),
  },
};

// ---------- helpers ----------

const esc = (s) =>
  String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const num = (v) => {
  const n = parseFloat(v);
  return Number.isFinite(n) ? n : null;
};
const isSet = (v) => v !== undefined && v !== null && v !== "";
const list = (v) => (Array.isArray(v) ? v : v ? [v] : []).filter(Boolean);
const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);
const fmtW = (w) => (w == null ? "–" : Math.abs(w) >= 1000 ? `${(w / 1000).toFixed(2)} kW` : `${Math.round(w)} W`);
const fmtWh = (w) => (w == null ? "–" : w >= 1000 ? `${(w / 1000).toFixed(w >= 10000 ? 1 : 2)} kWh` : `${Math.round(w)} Wh`);
const fmtH = (h) => {
  if (h >= 48) return `${Math.round(h / 24)} days`;
  const m = Math.round(h * 60);
  return m < 60 ? `${m} min` : h >= 10 ? `${Math.round(h)} h` : `${Math.floor(m / 60)} h ${m % 60} min`;
};

const resolve = (hass, cfg) => {
  const out = {};
  const wanted = { solar: cfg.solar_device, battery: cfg.battery_device, inverter: cfg.inverter_device };
  for (const [part, dev] of Object.entries(wanted)) {
    if (!dev) continue;
    const mine = Object.values(hass.entities || {}).filter((e) => e.device_id === dev).map((e) => {
      const st = hass.states[e.entity_id], a = (st && st.attributes) || {};
      return {
        id: e.entity_id, dom: e.entity_id.split(".")[0], dc: a.device_class, diag: !!e.entity_category,
        h: `${e.entity_id} ${e.translation_key || ""} ${e.name || ""} ${a.friendly_name || ""}`.toLowerCase(),
      };
    });
    for (const [key, test] of Object.entries(FIND[part])) {
      const hit = mine.find(test);
      if (hit) out[key] = hit.id;
    }
  }
  for (const [k, v] of Object.entries(cfg.entities || {})) if (isSet(v)) out[k] = v;
  return out;
};

// ---------- what the system is doing ----------

const FLOW_MIN = 2; // W; below this nothing is drawn as flowing

const compute = (hass, cfg, ids) => {
  const st = hass.states;
  const raw = (k) => (ids[k] ? st[ids[k]] : undefined);
  const val = (k) => {
    const s = raw(k);
    if (!s) return null;
    const n = num(s.state), u = s.attributes.unit_of_measurement;
    return n == null ? null : /^k(W|Wh)$/.test(u) ? n * 1000 : n;
  };
  const gone = (k) => !!ids[k] && (!raw(k) || raw(k).state === "unavailable");
  const m = { ids };

  m.solar = val("solar_power");
  m.solarGone = gone("solar_power");
  m.today = val("solar_today");
  m.total = val("solar_total");
  const words = (k) => {
    const s = raw(k);
    if (!s || ["unknown", "unavailable"].includes(s.state)) return "";
    return cap(String(hass.formatEntityState ? hass.formatEntityState(s) : s.state).replace(/_/g, " "));
  };
  m.stage = words("charge_stage");
  const err = raw("charger_error");
  m.error = err && !["unknown", "unavailable"].includes(err.state) && !/^no.?error$/i.test(err.state) && err.state !== "0" ? words("charger_error") : "";

  m.soc = val("soc");
  m.batGone = gone("soc") || (!ids.soc && gone("battery_voltage"));
  m.amps = val("battery_current");
  m.volts = val("battery_voltage") ?? val("inverter_battery_voltage");
  m.temp = val("battery_temp");
  m.cycles = val("battery_cycles");
  m.delta = val("cell_delta");
  m.problem = !!raw("battery_problem") && raw("battery_problem").state === "on";
  let net = val("battery_power");
  if (net == null && m.amps != null && val("battery_voltage") != null) net = m.amps * val("battery_voltage");
  if (net != null && cfg.battery_invert) net = -net;
  if (m.amps != null && cfg.battery_invert) m.amps = -m.amps;
  m.net = net; // + charging, - discharging
  m.stored = val("stored_energy");

  // The inverter goes silent when it is off, so "unknown" readings mean off.
  // "unavailable" means the ESP32 itself is offline.
  const run = raw("inverter_running"), ac = raw("ac_voltage"), sw = raw("inverter_switch");
  m.ac = val("ac_voltage");
  const lead = run || ac || sw;
  m.inv = !lead ? "none" : lead.state === "unavailable" ? "offline" : run ? (run.state === "on" ? "on" : "off")
    : ac ? (m.ac > 100 ? "on" : "off") : sw.state === "on" ? "on" : "off";
  // The lights plug is powered by the inverter, so with the inverter off it has no power
  // whatever its last reported state was.
  const plug = cfg.lights_switch ? st[cfg.lights_switch] : null;
  m.lights = !cfg.lights_switch ? "none" : m.inv === "off" ? "nopower" : !plug ? "missing" : ["on", "off"].includes(plug.state) ? plug.state : "offline";
  m.out = m.inv === "on" ? val("inverter_power") : m.inv === "off" ? 0 : null;

  const low = Number(cfg.low_soc), wh = m.stored != null && m.soc > 0 ? m.stored / (m.soc / 100) : null;
  m.isLow = m.soc != null ? m.soc <= low : m.volts != null && m.volts <= Number(cfg.low_voltage);
  m.time = null;
  if (wh && net != null && Math.abs(net) >= 5) {
    if (net < 0 && m.soc > low) m.time = { v: fmtH((((m.soc - low) / 100) * wh) / -net), l: `until ${low}%` };
    if (net > 0 && m.soc < 100) m.time = { v: fmtH((((100 - m.soc) / 100) * wh) / net), l: "until full" };
  }

  const charging = net != null && net >= FLOW_MIN, draining = net != null && net <= -FLOW_MIN;
  const sun = m.solar != null && m.solar >= FLOW_MIN;
  m.flow = {
    solar: sun ? m.solar : 0,
    battery: m.inv === "on" ? Math.max(m.out || 0, 1) : 0,
    ac: m.inv === "on" && m.out >= FLOW_MIN ? m.out : 0,
  };
  m.dir = charging ? "up" : draining ? "down" : "";

  const left = m.time ? ` ${m.time.v} ${m.time.l}.` : "";
  const soc = m.soc != null ? `${Math.round(m.soc)}%` : m.volts != null ? `${m.volts.toFixed(2)} V` : "";
  const invWord = m.inv === "on" ? (m.out >= FLOW_MIN ? `Inverter supplying ${fmtW(m.out)}.` : "Inverter on, nothing drawing power.")
    : m.inv === "off" ? "Inverter off." : "";
  let r;
  if (!Object.keys(ids).length) r = ["bad", "mdi:cog", "Not set up yet", "Edit the card and pick your three devices."];
  else if (m.problem) r = ["bad", "mdi:battery-alert", "Battery reports a problem", "Check the BMS readings."];
  else if (m.error) r = ["bad", "mdi:alert", "Solar charger error", `${m.error}.`];
  else if (m.batGone) r = ["bad", "mdi:bluetooth-off", "Battery not reporting", "Out of Bluetooth range, or the proxy is offline."];
  else if (m.isLow) r = ["bad", "mdi:battery-low", `Battery low at ${soc}`, `${charging ? `Charging at ${fmtW(net)}.` : invWord}${left}`];
  else if (m.temp != null && m.temp <= Number(cfg.cold_temp)) r = ["cold", "mdi:snowflake-alert", "Battery is very cold", `${m.temp.toFixed(1)} °C. Don't charge it below freezing.`];
  else if (m.inv === "offline") r = ["wait", "mdi:wifi-off", "Inverter monitor offline", "The ESP32 isn't connected, so its state isn't known."];
  else if (charging) r = ["ok", "mdi:solar-power", `Charging at ${fmtW(net)}`, `Battery ${soc}.${left || ` ${invWord}`}`];
  else if (draining) r = ["wait", "mdi:battery-arrow-down", sun ? "Solar and battery sharing" : "Running on battery", `Using ${fmtW(-net)} from the battery.${left}`];
  else if (sun && m.inv === "on") r = ["ok", "mdi:solar-power", "Running on solar", `Battery holding at ${soc}. ${invWord}`];
  else if (m.inv === "on") r = ["ok", "mdi:glass-mug-variant", "Bar is powered", `Battery ${soc}. ${invWord}`];
  else r = ["off", "mdi:power-sleep", sun ? "Solar trickling in" : "Resting", `Battery ${soc}. ${invWord}`];
  [m.tone, m.icon, m.head, m.why] = r;
  return m;
};

// ---------- drawing (800 x 490 units), after a photo of the real bar ----------

// The battery and inverter hang on the back wall, seen through a hole in the bar's left
// front panel. Cables run down that wall, so they pass out of sight behind the counter.
const P_SOLAR = "M466,125V152M466,165V262M466,279V352Q466,358 460,358";
const P_DC = "M447,334V322";
const P_AC = "M413,300H409Q403,300 403,294V279M403,262V166";

const HOLE = "M396,277H472V385H396Z";

const lights = () => {
  const cols = ["#ffd27a", "#ffe3a6", "#ffc46b"];
  let s = '<path class="wire" d="M125,166Q160,178 195,166T265,166T335,166T405,166T475,166T545,166T615,166T680,166"/>';
  for (let i = 0; i < 15; i++) {
    const x = 143 + i * 37, y = 173 + (i % 2) * 2;
    s += `<g style="--b:${cols[i % 3]}"><circle class="bh" cx="${x}" cy="${y}" r="11"/><circle class="bc" cx="${x}" cy="${y}" r="3.8"/></g>`;
  }
  return s;
};

// the four panels; each leans a little less than the one to its left
const panels = () => [[251, 20], [321, 16], [392, 13], [466, 9]].map(([x, lean]) => {
  const at = (u, v) => `${(x + lean * (1 - v) + u * 65).toFixed(1)},${(92 + v * 34).toFixed(1)}`;
  const d = `M${at(0, 0)}L${at(1, 0)}L${at(1, 1)}L${at(0, 1)}Z`;
  let g = "";
  for (let i = 1; i < 6; i++) g += `M${at(i / 6, 0)}L${at(i / 6, 1)}`;
  for (let i = 1; i < 4; i++) g += `M${at(0, i / 4)}L${at(1, i / 4)}`;
  return `<path class="pv" d="${d}"/><path class="pvl" d="${g}"/><path class="shine" d="${d}"/>`;
}).join("");

const birch = () => {
  let limbs = "M166,170Q172,90 164,22M168,110Q140,80 112,70M168,92Q200,62 222,58M167,70Q148,46 134,42M166,54Q184,34 198,34M169,128Q200,104 236,96M168,134Q130,112 92,106", twigs = "";
  [[112, 70], [124, 74], [134, 42], [146, 50], [156, 34], [166, 24], [178, 38], [190, 34], [200, 36], [210, 60], [222, 58], [232, 72], [236, 96], [100, 88], [92, 106], [150, 74], [186, 72]].forEach(([x, y], i) => {
    for (let k = 0; k < 4; k++) {
      const dx = (x < 166 ? -1 : 1) * (4 + k * 3), len = 38 + ((i * 13 + k * 17) % 40);
      twigs += `M${x + k * 3 - 4},${y}q${dx},4 ${dx},${len}`;
    }
  });
  return `<path class="twigs" d="${twigs}"/><path class="limbs" d="${limbs}"/>`;
};

const scene = (cfg, view) => {
  const lines = (x0, x1, y0, y1, step) => { let d = ""; for (let y = y0; y < y1; y += step) d += `M${x0},${y}H${x1}`; return d; };
  const uprights = (xs, y0, y1) => xs.map((x) => `M${x},${y0}V${y1}`).join("");
  let boards = "", stars = "", rain = "";
  for (let x = 0; x < 800; x += 13) boards += `M${x},196V372`;
  [[290, 40], [262, 74], [330, 28], [420, 58], [505, 24], [560, 70], [690, 110], [60, 60], [40, 120], [745, 50], [110, 24], [720, 84]].forEach(([x, y], i) =>
    (stars += `<circle cx="${x}" cy="${y}" r="${1 + (i % 3) * 0.4}" style="animation-delay:${-i * 0.7}s"/>`));
  for (let i = 0; i < 34; i++) rain += `<path d="M${(i * 97) % 800},${(i * 53) % 120 - 20}l-5,18" style="animation-delay:${-((i * 0.37) % 1).toFixed(2)}s"/>`;
  const cloud = (x, y, k) => `<path d="M${x},${y}h${70 * k}a${15 * k},${15 * k} 0 0 0 ${-4 * k},${-30 * k}a${23 * k},${23 * k} 0 0 0 ${-43 * k},${-8 * k}a${19 * k},${19 * k} 0 0 0 ${-23 * k},${38 * k}Z"/>`;
  const cable = (cls, d) => `<path class="cab" d="${d}"/><path class="live ${cls}" d="${d}"/><path class="dash ${cls}" d="${d}"/>`;
  const post = (x, w) => `<rect class="oak" x="${x}" y="160" width="${w}" height="228"/><path class="oakl" d="M${x + w * 0.35},164V364M${x + w * 0.7},164V364"/><rect class="oak" x="${x - 2}" y="364" width="${w + 4}" height="25" rx="1"/>`;
  const plate = (x, y, w, h, c, a) => `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="1.5" fill="${c}"/><path stroke="${a}" stroke-width="1.6" fill="none" d="M${x + 4},${y + h * 0.35}h${w - 8}M${x + 6},${y + h * 0.65}h${w - 12}"/>`;
  const eye = (x, y) => `<circle cx="${x}" cy="${y}" r="3.4" fill="#d9b23c"/><circle cx="${x}" cy="${y}" r="2.1" fill="#1f5fae"/>`;

  return `<svg class="art" viewBox="${view.join(" ")}" aria-hidden="true">
  <defs>
    <linearGradient id="gb-sky" x1="0" y1="0" x2="0" y2="1"><stop class="s1" offset="0"/><stop class="s2" offset=".75"/></linearGradient>
    <linearGradient id="gb-in" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#ffc56b" stop-opacity=".75"/><stop offset="1" stop-color="#ffb24d" stop-opacity=".12"/></linearGradient>
    <radialGradient id="gb-pool"><stop offset="0" stop-color="#ffc56b" stop-opacity=".5"/><stop offset="1" stop-color="#ffc56b" stop-opacity="0"/></radialGradient>
    <clipPath id="gb-bat"><rect x="476" y="310" width="52" height="46" rx="3"/></clipPath>
  </defs>
  <rect width="800" height="490" fill="url(#gb-sky)"/>
  <g class="stars">${stars}</g>
  <g class="sun"><circle cx="650" cy="66" r="38" opacity=".22"/><circle cx="650" cy="66" r="24"/></g>
  <path class="moon" d="M640,44a24,24 0 1 0 20,37a20,20 0 0 1 -20,-37Z"/>
  <g class="clouds">${cloud(20, 92, 1)}${cloud(560, 76, 1.1)}${cloud(300, 60, 0.75)}</g>
  <path class="hedge" d="M0,210Q30,150 70,168Q100,140 130,180V240H0ZM690,190Q720,150 752,166Q784,150 800,176V240H690ZM300,96l8,-22l7,18l9,-28l8,24l9,-20l8,18l10,-26l8,24l9,-16l7,28Z"/>
  ${birch()}
  <rect class="fence" y="196" width="800" height="176"/><path class="fencel" d="${boards}"/><path class="rail" d="M0,232H800M0,300H800"/><rect class="gravel" y="352" width="800" height="24"/>
  <path class="cpost" d="M52,190h9v186h-9ZM742,190h9v186h-9Z"/>
  <rect class="grass" y="374" width="800" height="116"/><path class="mow" d="M0,408H800V424H0ZM0,446H800V466H0Z"/>

  <path class="floor" d="M222,346H658L722,390H78Z"/><rect class="slab" x="78" y="388" width="644" height="10"/>
  <rect class="wall" x="222" y="158" width="436" height="190"/><path class="walll" d="${lines(222, 658, 172, 346, 12)}"/><path class="stud" d="${uprights([225, 262, 300, 338, 420, 460, 500, 540, 580, 620, 655], 158, 347)}"/>
  ${plate(240, 236, 17, 12, "#8f3a4a", "#e8c9c9")}${plate(306, 194, 27, 20, "#3a3533", "#c9574c")}${plate(310, 224, 17, 24, "#6d8a62", "#e6e0b8")}${plate(272, 240, 21, 18, "#d8cfb4", "#6e6048")}${plate(428, 190, 24, 32, "#34302e", "#d8d2c4")}${plate(634, 226, 18, 26, "#d9a92f", "#8f2f22")}
  <rect class="sign" x="484" y="188" width="136" height="34" rx="4"/><text class="signt" x="552" y="211" text-anchor="middle" ${String(cfg.sign).length > 10 ? 'textLength="120" lengthAdjust="spacingAndGlyphs"' : ""}>${esc(cfg.sign)}</text>

  <path class="sofa" d="M158,300q0,-12 12,-12h150q12,0 12,12v64h-174Z"/><path class="seat" d="M150,326q0,-8 8,-8h10q8,0 8,8v8h140v-8q0,-8 8,-8h10q8,0 8,8v46h-192Z"/><path class="seam" d="M246,334v38M176,350h140"/>
  <path fill="#3d8f95" d="M184,304l24,-4l4,28l-24,3Z"/><path fill="#d9a441" d="M284,300l24,5l-5,26l-23,-4Z"/><path class="sleg" d="M160,372v10M332,372v10"/>
  <path class="stone" d="M350,322q0,-9 18,-9t18,9q0,5 -4,5h-28q-4,0 -4,-5ZM360,327h16l6,56h-28Z"/>

  <path class="lit" d="M125,162H680V264H391V388H125Z" fill="url(#gb-in)"/>
  <path class="glass" d="M416,264v-16h11v16ZM432,264v-12h9v12Z"/><path class="tap" d="M520,264v-20h-6v-6h6v-7h30v7h6v6h-6v20h-7v-20h-16v20Z"/><path class="tapk" d="M524,231v-9h5v9ZM541,231v-9h5v9Z"/>
  <g><path d="M660,264q-4,-13 6,-14q8,0 10,-9q6,10 0,18l-5,5Z" fill="#a35a2c"/><path d="M660,252q-8,-8 -4,-14q3,6 8,12Z" fill="#33413a"/><circle cx="675" cy="242" r="3.6" fill="#b5652f"/><path d="M672,239q1,-5 3,-3q2,-3 4,2ZM677,245q3,3 0,5Z" fill="#c8322b"/><path d="M678,241l4,1l-4,2Z" fill="#e3b04a"/></g>

  ${post(107, 18)}${post(680, 16)}
  <rect class="front" x="390" y="270" width="290" height="118"/><path class="frontl" d="${lines(390, 680, 281, 388, 11)}"/><path class="oak" d="M476,270h8v118h-8ZM570,270h8v118h-8Z"/>
  <rect class="counter" x="356" y="263" width="326" height="7" rx="1"/><path class="brace" d="M480,284V272M574,284V272"/>
  ${post(377, 14)}
  <rect class="oak" x="100" y="156" width="602" height="8"/>
  <path class="brace" d="M122,212Q126,176 160,164M380,206Q374,176 342,164M388,206Q394,176 426,164M684,212Q680,176 646,164"/>
  <path class="roof" d="M282,88H538L716,144Q722,150 716,156H84Q78,150 84,144Z"/><path class="hip" d="M282,88L100,150M538,88L700,150M84,146H716"/><rect class="fascia" x="84" y="153" width="632" height="4"/>
  ${panels()}

  <path class="wall" d="${HOLE}"/><path class="walll" d="${lines(397, 471, 287, 384, 12)}"/><path class="stud" d="M420,278V385"/><path class="shade" d="M396,277H472V284H402V385H396Z"/><path class="cut" d="${HOLE}"/>
  <path class="dark" fill-rule="evenodd" d="M0,0H800V490H0ZM125,162V388H391V264H680V162Z"/><path class="dark in" d="M125,162H680V264H391V388H125Z"/>
  <path class="lit glow" d="M125,162H680V264H391V388H125Z" fill="url(#gb-in)"/>
  <ellipse class="pool" cx="400" cy="396" rx="360" ry="46" fill="url(#gb-pool)"/>
  ${cable("solar", P_SOLAR)}${cable("dc", P_DC)}${cable("ac", P_AC)}
  <g class="pea"><path d="M383,206q-16,18 -16,50q5,8 10,2q3,8 9,1q5,4 7,-4q4,-26 -2,-47Z" fill="#1f8c86"/><path d="M382,214q-8,18 -9,38M386,214q-2,18 -1,40M389,214q2,14 1,34" fill="none" stroke="#6fc3a0" stroke-width="1.2"/>
    ${eye(372, 250)}${eye(380, 238)}${eye(382, 255)}${eye(389, 246)}${eye(377, 226)}<path d="M379,210q-3,-12 7,-16q3,-3 3,-9q-1,-5 4,-5q4,0 4,4q0,20 -8,28q-6,4 -10,-2Z" fill="#1b6fb0"/><path d="M397,182l5,2l-5,2Z" fill="#e8d9a0"/><path d="M393,180l-2,-7M394,180v-8M395,180l3,-7" stroke="#3fb0a4" stroke-width="1.2"/></g>
  <g class="inv" transform="translate(21.4,103.5) scale(.82)"><rect class="case" x="478" y="214" width="48" height="52" rx="5"/><path class="fin" d="M484,254h36M484,259h36"/><rect class="scr" x="485" y="221" width="34" height="18" rx="2"/><path class="sine" d="M489,230q3.2,-9 6.5,0t6.5,0t6.5,0t6.5,0"/><circle class="led" cx="502" cy="247" r="3"/></g>
  <g class="bat" transform="translate(21.4,86.7) scale(.82)"><path class="term" d="M480,300h9v5h-9ZM515,300h9v5h-9Z"/><rect class="case" x="470" y="304" width="64" height="58" rx="5"/><rect class="well" x="476" y="310" width="52" height="46" rx="3"/>
    <g clip-path="url(#gb-bat)"><rect class="fill" x="476" y="310" width="52" height="46"/></g><path class="tick" d=""/>
    <path class="bolt" d="M505,317l-12,18h8l-3,14l13,-19h-8Z"/></g>
  ${lights()}
  <g class="rain">${rain}</g>
</svg>`;
};

const STYLE = `
  :host { display:block; --gb-sun:#f5b93a; --gb-bat:#4fc38a; --gb-ac:#55b4e8; --gb-bad:var(--error-color,#ef5350);
    --gb-fg:var(--primary-text-color,#fff); --gb-mut:var(--secondary-text-color,#aaa); }
  ha-card { display:block; box-sizing:border-box; padding:16px; overflow:hidden; font-size:14px; }
  [hidden] { display:none !important; }
  .t-ok { --tone:var(--gb-bat); } .t-wait { --tone:var(--gb-sun); } .t-bad { --tone:var(--gb-bad); } .t-off,.t-cold { --tone:var(--gb-ac); }
  .head { display:flex; align-items:center; gap:14px; margin-bottom:12px; }
  .badge { width:48px; height:48px; border-radius:14px; flex:none; display:flex; align-items:center; justify-content:center; --mdc-icon-size:26px;
    background:color-mix(in srgb, var(--tone) 20%, transparent); color:color-mix(in srgb, var(--tone) 65%, var(--gb-fg)); }
  .ht { flex:1; min-width:0; } .title { font-size:.85em; color:var(--gb-mut); line-height:1.3; }
  .hl { font-size:1.2em; font-weight:700; line-height:1.25; color:var(--gb-fg); } .sub { color:var(--gb-mut); line-height:1.35; }

  .stage { position:relative; border-radius:14px; overflow:hidden; }
  .art { display:block; width:100%; height:auto; }
  .s1,.s2 { transition:stop-color 2s; } .s1 { stop-color:#5fa9da; } .s2 { stop-color:#cfe6ee; }
  .dusk .s1 { stop-color:#51598f; } .dusk .s2 { stop-color:#f0a777; } .night .s1 { stop-color:#0f1631; } .night .s2 { stop-color:#2b3760; }
  .grey .s1 { stop-color:#8297a5; } .grey .s2 { stop-color:#c5d0d4; } .grey.night .s1 { stop-color:#141a2b; } .grey.night .s2 { stop-color:#2a3347; }
  .stars,.moon,.clouds,.rain { display:none; } .night:not(.grey) .stars,.night:not(.grey) .moon,.cloudy .clouds,.wet .rain { display:inline; }
  .night .sun,.grey .sun { display:none; } .sun { fill:#ffe08a; } .dusk .sun { fill:#ffc27a; transform:translateY(46px); } .moon { fill:#eef0dc; } .stars { fill:#fff; }
  .stars circle { animation:gb-tw 4s ease-in-out infinite; } @keyframes gb-tw { 50% { opacity:.25; } }
  .clouds { fill:#f4f8fa; opacity:.85; } .night .clouds { fill:#4a5676; opacity:.7; } .rain path { stroke:#cfe4f2; stroke-width:1.6; opacity:.6; animation:gb-rain .8s linear infinite; }
  @keyframes gb-rain { to { transform:translate(-110px,400px); } }
  .hedge { fill:#6d7f55; } .twigs { fill:none; stroke:#a8735c; stroke-width:1; opacity:.75; } .limbs { fill:none; stroke:#c9b19b; stroke-width:3.2; stroke-linecap:round; }
  .fence { fill:#8d7358; } .fencel { stroke:#755d45; stroke-width:1.2; } .rail { stroke:#6f5841; stroke-width:4; } .gravel { fill:#a7a49d; } .cpost { fill:#b7b3aa; } .grass { fill:#5f8c4b; } .mow { fill:#699853; }
  .floor { fill:#8e9294; } .slab { fill:#b3b6b7; } .wall { fill:#4a3327; } .walll { stroke:#3a271d; stroke-width:1.4; } .stud { stroke:#6b4d39; stroke-width:4; }
  .oak { fill:#b9824f; } .oakl { stroke:#9c6a3d; stroke-width:1; } .brace { fill:none; stroke:#c48d58; stroke-width:9; } .front { fill:#c3925f; } .frontl { stroke:#a27445; stroke-width:1.3; } .counter { fill:#ead0ae; }
  .roof { fill:#656b67; } .hip { fill:none; stroke:#555b57; stroke-width:1.4; } .fascia { fill:#1f2321; }
  .pv { fill:#2a4a78; stroke:#dfe5ea; stroke-width:2.2; } .pvl { stroke:#6f8db8; stroke-width:.7; } .shine { fill:#ffe9a8; opacity:0; transition:opacity 1.5s; } .stage.sunny .shine { opacity:calc(var(--lvl,0) * .38); }
  .sofa { fill:#6a7077; } .seat { fill:#858c93; } .seam { fill:none; stroke:#6a7077; stroke-width:1.6; } .sleg { stroke:#e8e4da; stroke-width:4; } .stone { fill:#b79f86; stroke:#94806b; }
  .lit { opacity:0; transition:opacity 1s; } .lit-up .lit { opacity:.3; } .lit-up:not(.night):not(.dusk) .glow { opacity:0; }
  .glass { fill:#cfe0e2; opacity:.8; } .tap { fill:#d6b45c; } .tapk { fill:#8f3d35; } .sign { fill:#26363c; stroke:#d6b45c; stroke-width:1.5; } .signt { fill:#f0dca4; font:700 15px Georgia, serif; letter-spacing:1px; }
  .cut { fill:none; stroke:#ead0ae; stroke-width:2.5; stroke-linejoin:round; } .shade { fill:#000; opacity:.35; }
  .dark { fill:#0a1030; opacity:0; transition:opacity 2s; } .dusk .dark { opacity:.22; } .night .dark { opacity:.55; } .lit-up.dusk .dark.in { opacity:.04; } .lit-up.night .dark.in { opacity:.16; }
  .wire { fill:none; stroke:#1c1f22; stroke-width:1.4; }
  .bh { fill:var(--b); opacity:0; } .bc { fill:#8b8f92; } .lit-up .bc { fill:var(--b); } .lit-up .bh { opacity:.22; } .lit-up.night .bh,.lit-up.dusk .bh { opacity:.42; }
  .pool { opacity:0; } .lit-up.night .pool,.lit-up.dusk .pool { opacity:1; } .night .pea { opacity:.65; } .night.lit-up .pea { opacity:1; }
  .cab,.live,.dash { fill:none; stroke-linecap:round; } .cab { stroke:#59646a; stroke-width:5; } .live { stroke-width:5; opacity:0; transition:opacity .8s; }
  .solar { stroke:var(--gb-sun); } .dc { stroke:var(--gb-bat); } .ac { stroke:var(--gb-ac); } .live.go { opacity:1; }
  .dash { stroke:#fff; stroke-width:2.2; stroke-dasharray:6 14; display:none; } .dash.go { display:inline; animation:gb-flow 1.6s linear infinite; } .dash.mid { animation-duration:.9s; } .dash.fast { animation-duration:.5s; }
  @keyframes gb-flow { to { stroke-dashoffset:-20px; } }
  .case { fill:#d9dee0; stroke:#9aa5aa; } .fin { stroke:#9aa5aa; stroke-width:2; } .scr { fill:#15242c; } .sine { fill:none; stroke:#7fd6ff; stroke-width:1.8; opacity:0; } .on .sine { opacity:1; }
  .led { fill:#7a8488; } .on .led { fill:#4be08f; } .stage.lost .led { fill:var(--gb-bad); }
  .term { fill:#8b979c; } .well { fill:#1b2529; } .fill { fill:var(--gb-bat); transform-box:fill-box; transform-origin:bottom; transform:scaleY(var(--soc,0)); transition:transform 1.5s; } .low .fill { fill:var(--gb-bad); }
  .tick { stroke:#fff; stroke-opacity:.65; stroke-width:1.2; stroke-dasharray:3 3; } .bolt { display:none; fill:#fff; } .charge .bolt { display:inline; animation:gb-pulse 1.8s ease-in-out infinite; } @keyframes gb-pulse { 50% { opacity:.35; } }
  .still * { animation:none !important; }

  button { all:unset; box-sizing:border-box; cursor:pointer; -webkit-tap-highlight-color:transparent; }
  button:focus-visible { outline:2px solid var(--primary-color,#03a9f4); outline-offset:2px; }
  .lb { position:absolute; transform:translateY(-50%); padding:4px 9px; border-radius:10px; background:rgba(15,22,30,.74); color:#fff; font-size:12px; line-height:15px; white-space:nowrap; }
  .lb b { display:block; font-size:16px; line-height:20px; font-variant-numeric:tabular-nums; } .lb.c { transform:translate(-50%,-50%); text-align:center; } .lb.s { transform:translate(-50%,-50%); text-align:center; } .lb.c b { display:inline; margin-right:5px; }
  .lb.l-solar b { color:#ffd676; } .lb.l-inv b { color:#9bd8fa; } .lb.l-bat b { color:#8be8b8; } .low .lb.l-bat b { color:#ff9c94; }

  .meter { position:relative; height:10px; border-radius:5px; margin:14px 0 4px; background:color-mix(in srgb, var(--gb-fg) 13%, transparent); }
  .meter i { position:absolute; inset:0 auto 0 0; border-radius:5px; background:var(--gb-bat); transition:width 1s; } .meter.low i { background:var(--gb-bad); }
  .meter u { position:absolute; top:-3px; bottom:-3px; width:2px; background:var(--gb-fg); opacity:.7; }
  .marks { position:relative; height:16px; font-size:11px; color:var(--gb-mut); } .marks span { position:absolute; transform:translateX(-50%); white-space:nowrap; }
  .tiles { display:grid; grid-template-columns:repeat(auto-fit,minmax(140px,1fr)); gap:8px; margin-top:8px; }
  .tile { padding:10px 12px; border-radius:12px; background:color-mix(in srgb, var(--gb-fg) 6%, transparent); min-width:0; }
  .tn { display:flex; align-items:center; gap:5px; font-size:12px; color:var(--gb-mut); --mdc-icon-size:15px; } .tn ha-icon { color:var(--c); }
  .tv { font-size:20px; font-weight:700; line-height:27px; color:var(--gb-fg); font-variant-numeric:tabular-nums; } .td { font-size:12px; line-height:16px; color:var(--gb-mut); }
  .loads { display:flex; flex-wrap:wrap; gap:6px; margin-top:8px; }
  .load { display:flex; align-items:center; gap:6px; padding:6px 11px; border-radius:16px; font-size:13px; color:var(--gb-mut); background:color-mix(in srgb, var(--gb-fg) 6%, transparent); --mdc-icon-size:16px; }
  .load b { color:var(--gb-fg); } .load.act ha-icon { color:var(--gb-sun); }
  .ctl { display:flex; flex-wrap:wrap; gap:8px; margin-top:8px; }
  .ctl button { flex:1; display:flex; align-items:center; justify-content:center; gap:8px; min-height:44px; padding:0 14px; border-radius:12px; font-weight:600; text-align:center; color:var(--gb-fg); background:color-mix(in srgb, var(--gb-fg) 9%, transparent); --mdc-icon-size:20px; }
  .ctl .active { background:color-mix(in srgb, var(--gb-bat) 28%, transparent); } .ctl .ask { background:color-mix(in srgb, var(--gb-sun) 38%, transparent); } .ctl .busy { opacity:.6; cursor:default; }
`;

const VIEWS = { wide: [0, 0, 800, 490], narrow: [70, 24, 660, 466] };

class GardenBarSolarCard extends HTMLElement {
  constructor() {
    super();
    this.attachShadow({ mode: "open" });
  }

  static async getConfigElement() {
    if (!customElements.get("ha-form")) {
      try {
        const helpers = await window.loadCardHelpers();
        const entities = await helpers.createCardElement({ type: "entities", entities: [] });
        await entities.constructor.getConfigElement();
      } catch (e) {
        /* fall through to the wait below */
      }
      await Promise.race([customElements.whenDefined("ha-form"), new Promise((r) => setTimeout(r, 4000))]);
    }
    return document.createElement("garden-bar-solar-card-editor");
  }

  // Look for the bar's devices so the card works as soon as it is added
  static getStubConfig(hass) {
    const all = Object.values((hass && hass.entities) || {}).filter((e) => e.device_id);
    const name = (id) => {
      const d = ((hass && hass.devices) || {})[id] || {};
      return String(d.name_by_user || d.name || "");
    };
    const pick = (test) => {
      const ids = [...new Set(all.filter(test).map((e) => e.device_id))];
      return ids.find((id) => /\bbar\b/i.test(name(id))) || (ids.length === 1 ? ids[0] : "");
    };
    return {
      type: "custom:garden-bar-solar-card",
      solar_device: pick((e) => /^victron/.test(e.platform || "")),
      battery_device: pick((e) => e.platform === "bms_ble"),
      inverter_device: pick((e) => /inverter_output_power/.test(e.entity_id) && e.platform === "esphome"),
    };
  }

  setConfig(config) {
    if (!config) throw new Error("Invalid configuration");
    this._config = { ...DEFAULTS, ...config };
    this._built = "";
    if (this._hass) this._update();
  }

  set hass(hass) {
    this._hass = hass;
    this._update();
  }

  connectedCallback() {
    this._ro = new ResizeObserver(() => requestAnimationFrame(() => this._update()));
    this._ro.observe(this);
    this._io = new IntersectionObserver((e) => {
      this._visible = e[e.length - 1].isIntersecting;
      this._motion();
    });
    this._io.observe(this);
    this._mq = window.matchMedia("(prefers-reduced-motion: reduce)");
    this._mqf = () => this._motion();
    this._mq.addEventListener("change", this._mqf);
  }

  disconnectedCallback() {
    this._ro.disconnect();
    this._io.disconnect();
    this._mq.removeEventListener("change", this._mqf);
    clearTimeout(this._t);
    clearTimeout(this._lt);
    this._ask = this._want = this._lwant = null;
  }

  getCardSize() {
    return 9;
  }
  getGridOptions() {
    return { columns: 12, min_columns: 6 };
  }

  _update() {
    if (!this._hass || !this._config) return;
    const narrow = this.clientWidth > 0 && this.clientWidth < 520;
    const key = narrow ? "narrow" : "wide";
    if (this._built !== key) this._build(key);
    this._paint(compute(this._hass, this._config, resolve(this._hass, this._config)));
  }

  _build(key) {
    this._built = key;
    this._memo = {};
    const c = this._config, v = VIEWS[key];
    const at = (x, y) => `style="left:${(((x - v[0]) / v[2]) * 100).toFixed(2)}%;top:${(((y - v[1]) / v[3]) * 100).toFixed(2)}%"`;
    this.shadowRoot.innerHTML = `<style>${STYLE}</style><ha-card>
      <div class="head"><div class="badge"><ha-icon></ha-icon></div><div class="ht"><div class="title"></div><div class="hl"></div><div class="sub"></div></div></div>
      <div class="stage">${scene(c, v)}
        <button class="lb c l-solar" ${at(400, 56)}></button><button class="lb s l-inv" ${at(345, 437)}></button><button class="lb s l-bat" ${at(521, 437)}></button></div>
      <div class="meter"><i></i><u></u><u></u></div><div class="marks"></div>
      <div class="tiles"></div><div class="loads"></div><div class="ctl"></div></ha-card>`;
    const q = (this._q = (x) => this.shadowRoot.querySelector(x));
    const card = q("ha-card"), op = Math.max(0, Math.min(100, Number(c.background_opacity ?? 100)));
    const base = c.card_background || "var(--ha-card-background, var(--card-background-color, #fff))";
    card.style.cssText = [
      op < 100 || c.card_background ? `background:color-mix(in srgb, ${base} ${op}%, transparent)` : "",
      c.glass_background ? "backdrop-filter:blur(16px) saturate(1.4);-webkit-backdrop-filter:blur(16px) saturate(1.4)" : "",
      op < 100 ? "box-shadow:none" : "",
    ].filter(Boolean).join(";");
    card.addEventListener("click", (ev) => {
      const b = ev.target.closest("button");
      if (!b) return;
      if (b.dataset.act === "inv") this._toggle();
      else if (b.dataset.act === "lights") this._lights();
      else if (b.dataset.act === "auto") this._hass.callService("homeassistant", "toggle", { entity_id: this._config.auto_entity });
      else if (b.dataset.e) this.dispatchEvent(new CustomEvent("hass-more-info", { bubbles: true, composed: true, detail: { entityId: b.dataset.e } }));
    });
  }

  // The inverter's button is a toggle, so ask first, then wait for the state to follow
  _toggle() {
    const m = this._m;
    if (this._want || !["on", "off"].includes(m.inv)) return;
    clearTimeout(this._t);
    this._failed = false;
    if (this._config.confirm_switch && !this._ask) {
      this._ask = true;
      this._t = setTimeout(() => { this._ask = false; this._update(); }, 5000);
      return this._update();
    }
    this._ask = false;
    this._want = m.inv === "on" ? "off" : "on";
    const fail = () => { this._want = null; this._failed = true; clearTimeout(this._t); this._update(); };
    this._t = setTimeout(fail, 25000);
    Promise.resolve(this._hass.callService("switch", `turn_${this._want}`, { entity_id: m.ids.inverter_switch })).catch(fail);
    this._update();
  }

  _lights() {
    const now = this._m.lights, id = this._config.lights_switch;
    if (this._lwant || !["on", "off"].includes(now)) return;
    this._lwant = now === "on" ? "off" : "on";
    this._lfailed = false;
    const fail = () => { this._lwant = null; this._lfailed = true; clearTimeout(this._lt); this._update(); };
    this._lt = setTimeout(fail, 10000);
    Promise.resolve(this._hass.callService("homeassistant", `turn_${this._lwant}`, { entity_id: id })).catch(fail);
    this._update();
  }

  _html(sel, html) {
    if (this._memo[sel] === html) return;
    this._memo[sel] = html;
    this._q(sel).innerHTML = html;
  }

  _paint(m) {
    this._m = m;
    const c = this._config, st = this._hass.states, q = this._q, id = m.ids;
    if (this._want && m.inv === this._want) { this._want = null; clearTimeout(this._t); }

    if (this._lwant && m.lights === this._lwant) { this._lwant = null; clearTimeout(this._lt); }
    if (!["on", "off"].includes(m.lights)) this._lfailed = false;

    q(".head").className = `head t-${m.tone}`;
    q(".badge ha-icon").setAttribute("icon", m.icon);
    q(".title").textContent = c.title || "";
    q(".hl").textContent = m.head;
    q(".sub").textContent = m.why;

    // sky
    const sun = st["sun.sun"], el = sun ? num(sun.attributes.elevation) : null;
    const w = c.weather && st[c.weather] ? st[c.weather].state : "";
    const stage = q(".stage"), set = (k, on) => stage.classList.toggle(k, !!on);
    const night = el != null ? el < -4 : !!sun && sun.state === "below_horizon";
    set("night", night);
    set("dusk", !night && el != null && el < 5);
    set("grey", /^(cloudy|fog|rainy|pouring|lightning|hail|snowy)/.test(w));
    set("cloudy", /cloudy|rainy|pouring|lightning|hail|snowy/.test(w));
    set("wet", /rainy|pouring/.test(w));
    set("on", m.inv === "on");
    set("lit-up", m.lights === "none" ? m.inv === "on" : m.lights === "on");
    set("lost", m.inv === "offline");
    set("low", m.isLow);
    set("charge", m.dir === "up");
    set("sunny", m.flow.solar);
    stage.style.setProperty("--lvl", Math.min(1, 0.25 + m.flow.solar / (Number(c.solar_peak) || 200)).toFixed(2));
    stage.style.setProperty("--soc", m.soc != null ? (Math.max(0, Math.min(100, m.soc)) / 100).toFixed(3) : 0);
    const ty = (p) => (356 - 46 * (Math.max(0, Math.min(100, p)) / 100)).toFixed(1);
    q(".tick").setAttribute("d", `M476,${ty(c.low_soc)}h52`);
    for (const [k, f] of [["solar", m.flow.solar], ["dc", m.flow.battery], ["ac", m.flow.ac]]) {
      for (const p of stage.querySelectorAll(`.live.${k},.dash.${k}`)) {
        p.classList.toggle("go", f > 0);
        p.classList.toggle("mid", f >= 60 && f < 250);
        p.classList.toggle("fast", f >= 250);
      }
    }

    // labels on the picture
    const label = (cls, e, big, small) => {
      const b = q(cls);
      b.hidden = !e;
      b.dataset.e = e || "";
      this._html(cls, `<b>${esc(big)}</b><span>${esc(small)}</span>`);
    };
    label(".l-solar", id.solar_power, m.solarGone ? "Offline" : fmtW(m.solar), m.stage);
    const invSmall = { on: "to the bar", off: "inverter", offline: "inverter" }[m.inv];
    label(".l-inv", id.inverter_power || id.inverter_running, m.inv === "on" ? fmtW(m.out) : m.inv === "off" ? "Off" : "Offline", invSmall);
    label(".l-bat", id.soc || id.battery_voltage, m.batGone ? "Offline" : m.soc != null ? `${Math.round(m.soc)}%` : m.volts != null ? `${m.volts.toFixed(2)} V` : "–",
      m.net == null ? "battery" : m.dir ? `${m.dir === "up" ? "▲" : "▼"} ${fmtW(Math.abs(m.net))}` : "holding");

    // charge bar with the two switching levels
    const meter = q(".meter"), lo = Number(c.low_soc), hi = Number(c.restore_soc);
    meter.hidden = q(".marks").hidden = m.soc == null;
    meter.classList.toggle("low", m.isLow);
    meter.querySelector("i").style.width = `${Math.max(0, Math.min(100, m.soc ?? 0))}%`;
    meter.querySelectorAll("u").forEach((u, i) => (u.style.left = `${[lo, hi][i]}%`));
    const autoSet = !!c.auto_entity;
    meter.querySelectorAll("u")[1].hidden = !autoSet;
    this._html(".marks", `<span style="left:${lo}%">Low ${lo}%</span>${autoSet ? `<span style="left:${hi}%">Restart ${hi}%</span>` : ""}`);

    // tiles
    const tile = (e, ic, col, n, v, d) => `<button class="tile" data-e="${esc(e || "")}" style="--c:var(--gb-${col})"><div class="tn"><ha-icon icon="${ic}"></ha-icon>${n}</div><div class="tv">${esc(v)}</div><div class="td">${esc(d.filter(Boolean).join(" · "))}</div></button>`;
    const t = [];
    if (id.solar_today || id.solar_power) t.push(tile(id.solar_today || id.solar_power, "mdi:solar-power", "sun", "Solar today", fmtWh(m.today),
      [m.solar != null && Number(c.solar_peak) > 0 ? `${Math.round((m.solar / c.solar_peak) * 100)}% of panels` : "", m.total != null ? `${fmtWh(m.total)} total` : ""]));
    if (id.stored_energy || id.battery_voltage) t.push(tile(id.stored_energy || id.battery_voltage, "mdi:car-battery", "bat", id.stored_energy ? "Stored" : "Battery", id.stored_energy ? fmtWh(m.stored) : m.volts != null ? `${m.volts.toFixed(2)} V` : "–",
      [id.stored_energy && m.volts != null ? `${m.volts.toFixed(2)} V` : "", m.amps != null ? `${m.amps.toFixed(1)} A` : "", m.temp != null ? `${m.temp.toFixed(1)} °C` : ""]));
    if (m.inv !== "none") t.push(tile(id.inverter_power || id.ac_voltage || id.inverter_running, "mdi:sine-wave", "ac", "Inverter", m.inv === "on" ? fmtW(m.out) : m.inv === "off" ? "Off" : "Offline",
      m.inv === "on" ? [m.ac != null ? `${Math.round(m.ac)} V` : "", m.out != null && Number(c.inverter_max) > 0 ? `${Math.round((m.out / c.inverter_max) * 100)}% load` : ""] : [m.inv === "off" ? "no 230 V" : "ESP32 not connected"]));
    if (id.stored_energy && id.soc) t.push(tile(id.battery_power || id.soc, "mdi:timer-sand", "bat", "Time left", m.time ? m.time.v : "–", [m.time ? `about, ${m.time.l}` : m.net == null ? "no battery reading" : m.isLow && m.dir === "down" ? "already low" : "battery holding steady"]));
    this._html(".tiles", t.join(""));

    this._html(".loads", list(c.loads).map((e) => {
      const s = st[e], a = (s && s.attributes) || {};
      const n = s ? num(s.state) : null, act = n != null ? n >= 1 : !!s && s.state === "on";
      const v = !s ? "not found" : this._hass.formatEntityState ? this._hass.formatEntityState(s) : `${s.state}${a.unit_of_measurement ? ` ${a.unit_of_measurement}` : ""}`;
      return `<button class="load ${act ? "act" : ""}" data-e="${esc(e)}"><ha-icon icon="${esc(a.icon || (e.startsWith("light.") ? "mdi:lightbulb" : "mdi:power-socket-uk"))}"></ha-icon>${esc(a.friendly_name || e)} <b>${esc(v)}</b></button>`;
    }).join(""));

    // controls: the inverter button only appears once there is a switch to press
    let ctl = "";
    if (id.inverter_switch) {
      const on = m.inv === "on", known = on || m.inv === "off";
      const txt = !known ? "Inverter unavailable" : this._want ? `Switching ${this._want}…` : this._ask ? `Tap again to turn ${on ? "off" : "on"}` : this._failed ? `No response. Still ${m.inv}` : `Inverter ${m.inv}`;
      ctl += `<button data-act="inv" class="${this._ask ? "ask" : on ? "active" : ""} ${this._want || !known ? "busy" : ""}"><ha-icon icon="mdi:power"></ha-icon>${txt}</button>`;
    }
    if (m.lights !== "none") {
      const on = m.lights === "on", ok = on || m.lights === "off";
      const txt = !ok ? { nopower: "no power, inverter off", offline: "plug offline", missing: "plug not found" }[m.lights] : this._lwant ? `switching ${this._lwant}…` : this._lfailed ? `no response, still ${m.lights}` : m.lights;
      ctl += `<button data-act="lights" class="${on ? "active" : ""} ${!ok || this._lwant ? "busy" : ""}"><ha-icon icon="${on ? "mdi:string-lights" : "mdi:string-lights-off"}"></ha-icon>${esc(c.lights_name)}: ${txt}</button>`;
    }
    const auto = c.auto_entity && st[c.auto_entity];
    if (auto) ctl += `<button data-act="auto" class="${auto.state === "on" ? "active" : ""}"><ha-icon icon="mdi:autorenew"></ha-icon>Automatic ${auto.state === "on" ? "on" : "off"}</button>`;
    this._html(".ctl", ctl);
    q(".ctl").hidden = !ctl;
    q(".loads").hidden = !list(c.loads).length;
    this._motion();
  }

  // Stop animating when off screen, switched off, or the device asks for less motion
  _motion() {
    if (!this._q) return;
    this._q(".stage").classList.toggle("still", !this._config.animate || this._visible === false || !!(this._mq && this._mq.matches));
  }
}

// ---------- visual editor ----------

const LABELS = {
  solar_device: "Solar charger (Victron)", battery_device: "Battery (BMS)", inverter_device: "Inverter monitor (ESP32)",
  title: "Title", sign: "Sign on the wall", weather: "Weather, for the sky (optional)", loads: "Things to list underneath (optional)",
  lights_switch: "Garden lights plug (optional)", lights_name: "Name for the lights button",
  auto_entity: "Automatic switching on/off (optional)", low_soc: "Low battery level", restore_soc: "Restart level", low_voltage: "Low voltage (if no charge level)",
  cold_temp: "Cold battery warning at", solar_peak: "Panel size (0 = not shown)", inverter_max: "Inverter rating", battery_invert: "Swap charging and discharging",
  confirm_switch: "Ask before switching the inverter", animate: "Animate", background_opacity: "Background opacity", glass_background: "Frosted glass background",
  card_background: "Background colour (optional, e.g. #1c1c1c)",
};
const row = (name, selector) => ({ name, selector });
const number = (min, max, step, unit) => ({ number: { min, max, step, mode: "box", unit_of_measurement: unit } });
const SCHEMA = [
  row("solar_device", { device: {} }), row("battery_device", { device: {} }), row("inverter_device", { device: {} }),
  row("title", { text: {} }), row("sign", { text: {} }),
  row("weather", { entity: { domain: "weather" } }),
  row("loads", { entity: { domain: ["sensor", "switch", "light"], multiple: true } }),
  row("lights_switch", { entity: { domain: ["switch", "light", "input_boolean"] } }), row("lights_name", { text: {} }),
  row("auto_entity", { entity: { domain: ["input_boolean", "automation", "switch"] } }),
  { type: "expandable", name: "", flatten: true, title: "Levels and sizes", schema: [
    row("low_soc", number(0, 100, 1, "%")), row("restore_soc", number(0, 100, 1, "%")), row("low_voltage", number(10, 14, 0.1, "V")), row("cold_temp", number(-10, 15, 0.5, "°C")),
    row("solar_peak", number(0, 5000, 5, "W")), row("inverter_max", number(0, 10000, 50, "W")), row("battery_invert", { boolean: {} }), row("confirm_switch", { boolean: {} }),
  ] },
  { type: "expandable", name: "", flatten: true, title: "Appearance", schema: [
    row("animate", { boolean: {} }), row("background_opacity", { number: { min: 0, max: 100, step: 5, mode: "slider", unit_of_measurement: "%" } }), row("glass_background", { boolean: {} }), row("card_background", { text: {} }),
  ] },
];

class GardenBarSolarCardEditor extends HTMLElement {
  setConfig(config) {
    this._config = config || {};
    this._render();
  }
  set hass(hass) {
    this._hass = hass;
    this._render();
  }
  _render() {
    if (!this._config) return;
    if (!this._form) {
      if (!customElements.get("ha-form")) {
        this.textContent = "The form component could not be loaded. Edit this card in YAML, or refresh the page and try again.";
        return;
      }
      this._form = document.createElement("ha-form");
      this._form.computeLabel = (s) => LABELS[s.name] || s.title || s.name;
      this._form.schema = SCHEMA;
      this._form.addEventListener("value-changed", (ev) => {
        ev.stopPropagation();
        const out = { type: "custom:garden-bar-solar-card", ...this._config, ...ev.detail.value };
        for (const k of Object.keys(out)) {
          const v = out[k];
          if (k in DEFAULTS && (v === undefined || JSON.stringify(v) === JSON.stringify(DEFAULTS[k]))) delete out[k];
        }
        this._config = out;
        this.dispatchEvent(new CustomEvent("config-changed", { bubbles: true, composed: true, detail: { config: out } }));
        this._render();
      });
      this.replaceChildren(this._form);
    }
    if (this._hass) this._form.hass = this._hass;
    this._form.data = { ...DEFAULTS, ...this._config };
  }
}

if (!customElements.get("garden-bar-solar-card-editor")) customElements.define("garden-bar-solar-card-editor", GardenBarSolarCardEditor);
if (!customElements.get("garden-bar-solar-card")) customElements.define("garden-bar-solar-card", GardenBarSolarCard);

window.customCards = window.customCards || [];
window.customCards.push({ type: "garden-bar-solar-card", name: "Garden Bar Solar Card", description: "Animated view of the garden bar's solar, battery and inverter", preview: true });

console.info(`%c GARDEN-BAR-SOLAR-CARD %c v${CARD_VERSION} `, "background:#4fc38a;color:#10251b;font-weight:bold", "background:#333;color:#fff");

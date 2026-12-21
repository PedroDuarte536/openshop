// Small helpers for the pages in this folder. Elements are made one by one, so texts can never become markup.
const $ = (id) => document.getElementById(id);
/** make("button", { className: "btn", onclick }, "Save"). Properties that aren't known to the element become attributes. */
function make(tag, props = {}, ...children) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) { if (v === undefined || v === null) continue; if (k in e) e[k] = v; else e.setAttribute(k, v); }
  e.append(...children.flat().filter((c) => c !== null && c !== undefined && c !== false));
  return e;
}
const money = (cents) => (cents / 100).toFixed(2);
const names = new Intl.DisplayNames(["en"], { type: "region" });
const countryName = (c) => (c === "*" ? "Everywhere else" : names.of(c) ?? c);
const say = (id, text) => { $(id).textContent = text; $(id).hidden = !text; };
const when = (iso) => (iso ? new Date(iso).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }) : "");
const STATES = { open: ["To send", "warn"], sent: ["Sent", "ok"], collected: ["Collected", "ok"], cancelled: ["Cancelled", "bad"] };
const pill = (s) => make("span", { className: `pill ${STATES[s.state][1]}` }, s.state === "open" && s.pickup ? "To pick up" : STATES[s.state][0]);
const COUNTRIES = "AD AE AF AG AI AL AM AO AR AS AT AU AW AX AZ BA BB BD BE BF BG BH BI BJ BL BM BN BO BQ BR BS BT BW BY BZ CA CC CD CF CG CH CI CK CL CM CN CO CR CU CV CW CX CY CZ DE DJ DK DM DO DZ EC EE EG EH ER ES ET FI FJ FK FM FO FR GA GB GD GE GF GG GH GI GL GM GN GP GQ GR GT GU GW GY HK HN HR HT HU ID IE IL IM IN IO IQ IR IS IT JE JM JO JP KE KG KH KI KM KN KP KR KW KY KZ LA LB LC LI LK LR LS LT LU LV LY MA MC MD ME MF MG MH MK ML MM MN MO MP MQ MR MS MT MU MV MW MX MY MZ NA NC NE NF NG NI NL NO NP NR NU NZ OM PA PE PF PG PH PK PL PM PN PR PS PT PW PY QA RE RO RS RU RW SA SB SC SD SE SG SH SI SJ SK SL SM SN SO SR SS ST SV SX SY SZ TC TD TF TG TH TJ TK TL TM TN TO TR TT TV TW TZ UA UG UM US UY UZ VA VC VE VG VI VN VU WF WS YE YT ZA ZM ZW".split(" ").sort((a, b) => countryName(a).localeCompare(countryName(b)));

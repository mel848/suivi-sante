/* Tests de la logique pure : node tests/logic.test.js */
var assert = require('assert');
var L = require('../logic.js');
var D = 86400000;
var now = new Date(2026, 9, 12, 12, 0).getTime();
function day(n) { return new Date(2026, 9, 12 + n, 10, 0).getTime(); }
var n = 0;
function t(name, fn) { fn(); n++; }

t('symptômes synonymes', function () {
  assert(L.sameSymptom('Maux de tête', 'migraine'));
  assert(L.sameSymptom('Nausées', 'nausée'));
  assert(!L.sameSymptom('Fatigue', 'Nausées'));
});

t('posologie progressive et stock', function () {
  var d = L.newDrug({ name: 'X', slots: ['morning'], steps: [
    { until: L.ymd(day(-1)), doses: { morning: 0.5 } }, { until: '', doses: { morning: 1 } }],
    stock: { count: 10, asOf: day(-3) } });
  assert.strictEqual(L.dailyDose(d, L.startOfDay(day(-2))), 0.5);
  assert.strictEqual(L.dailyDose(d, L.startOfDay(day(0))), 1);
  /* sans prise confirmée : rien n'est retiré ; jours -2 et -1 confirmés : 0,5 + 0,5 -> reste 9 */
  assert.strictEqual(L.stockAt(d, now, L.emptyData()), 10);
  var D = L.emptyData(); L.markTaken(D, 'morning', day(-2), day(-2)); L.markTaken(D, 'morning', day(-1), day(-1));
  assert.strictEqual(L.stockAt(d, now, D), 9);
  var s = L.stockInfo(d, now, D);
  assert.strictEqual(s.daysLeft, 9);
  assert.strictEqual(L.ymd(s.lastDay), L.ymd(day(8)));
  assert(!s.low);
});

t('stock bas et traitement terminé', function () {
  var d = L.newDrug({ name: 'Y', slots: ['evening'], steps: [{ until: '', doses: { evening: 1 } }], stock: { count: 3, asOf: day(0) } });
  assert(L.stockInfo(d, now).low);
  var e = L.newDrug({ name: 'Z', slots: ['evening'], steps: [{ until: L.ymd(day(2)), doses: { evening: 1 } }], stock: { count: 30, asOf: day(0) } });
  var s = L.stockInfo(e, now);
  assert(s.ended && !s.low && s.daysLeft === 3);
  assert.strictEqual(L.stockInfo(L.newDrug({ name: 'W' }), now), null);
});

t('rappels de pharmacie une semaine avant la fin', function () {
  var data = L.emptyData();
  data.pharmacy.push({ id: 'a', name: 'p', ts: day(-10), rx: 'monthly', items: [] });
  data.pharmacy.push({ id: 'b', name: 'p', ts: day(-10), rx: 'quarterly', items: [] });
  data.pharmacy.push({ id: 'c', name: 'p', ts: day(-40), rx: 'monthly', items: [] });
  var r = L.pharmacyReminders(data, now);
  assert.strictEqual(r.length, 2);
  /* passage le 2 octobre : mensuelle jusqu'au 2 novembre -> rappel le 26 octobre ; trimestrielle jusqu'au 2 janvier -> rappel le 26 décembre */
  assert.strictEqual(L.ymd(r[0].day), L.ymd(day(14)));
  assert.strictEqual(r[0].daysLeft, 14);
  assert.strictEqual(L.ymd(r[1].day), L.ymd(day(75)));
  assert.strictEqual(r[1].daysLeft, 75);
  data.pharmacy.push({ id: 'd', name: 'p', ts: day(-30), rx: 'monthly', items: [] });
  data.pharmacy = data.pharmacy.filter(function (x) { return x.id !== 'a'; });
  var due = L.pharmacyReminders(data, now).filter(function (x) { return x.rx === 'monthly'; })[0];
  assert(due.due);
});

t('notifications programmées', function () {
  var data = L.emptyData();
  data.drugs.push(L.newDrug({ name: 'Sertraline', slots: ['morning'], steps: [{ until: '', doses: { morning: 1 } }] }));
  data.slots.morning.notify = true;
  data.slots.morning.time = '08:00';
  var up = L.upcomingNotifications(data, now, 2);
  assert(up.length === 2 && up[0].body.indexOf('Sertraline 1') === 0);
  assert(up[0].ts > now);
  data.slots.morning.hideNames = true;
  assert(L.upcomingNotifications(data, now, 1)[0].body.indexOf('Sertraline') < 0);
  data.slots.noon.notify = true; /* midi désactivé : pas de notification */
  assert(L.upcomingNotifications(data, now, 1).every(function (x) { return x.slot !== 'noon'; }));
});

t('causes possibles', function () {
  var data = L.emptyData();
  data.diseases.push({ id: 'm1', name: 'Migraine', symptoms: ['Maux de tête'], diagnosed: '', note: '' });
  data.drugs.push(L.newDrug({ name: 'Sertraline', action: 'Antidépresseur', sideEffects: ['Nausées', 'Maux de tête'] }));
  data.symptoms.push({ id: 's', name: 'Mal de tête', ts: day(-1) });
  data.symptoms.push({ id: 's2', name: 'Fatigue', ts: day(-1) });
  data.changes.push({ id: 'c', name: 'Sertraline', ts: day(-3), how: 'Début' });
  var c = L.causesFor(data, 'Maux de tête', now, null);
  assert.strictEqual(c.length, 2);
  assert.strictEqual(c[0].kind, 'drug'); /* modification récente : en premier */
  assert(L.causesFor(data, 'Fatigue', now, null).length === 0);
  assert(L.updateCauses(data, now, 6) === true);
  assert(L.updateCauses(data, now, 6) === false);
  assert.strictEqual(Object.keys(data.causes).length, 2);
});

t('sauvegarde et import', function () {
  var data = L.emptyData();
  data.drugs.push(L.newDrug({ name: 'A', slots: ['morning'], stock: { count: 5, asOf: now } }));
  data.diseases.push({ id: 'x', name: 'M', symptoms: ['a', 'a', 'b'] });
  var back = L.normalizeImported(JSON.parse(JSON.stringify(data)));
  assert.strictEqual(back.drugs.length, 1);
  assert.deepStrictEqual(back.diseases[0].symptoms, ['a', 'b']);
  assert.strictEqual(back.slots.evening.enabled, true);
  var old = L.normalizeImported({ symptoms: [{ ts: 1, name: 'x' }] });
  assert.strictEqual(old.slots.noon.enabled, false);
  assert.strictEqual(old.pharmacy.length, 0);
});

t('réponses IA', function () {
  var r = L.parseChatResponse('{"reply":"ok","events":[{"type":"pharmacy","detail":"trimestrielle"}]}', now);
  assert.strictEqual(r.events[0].type, 'pharmacy');
  assert.strictEqual(r.events[0].name, 'Passage à la pharmacie');
  var di = L.parseDiseaseInfo('```json\n{"symptoms":["a","A","b"],"treatments":[{"name":"X","action":"y"}]}\n```');
  assert.deepStrictEqual(di.symptoms, ['a', 'b']);
  assert.strictEqual(L.parseDrugInfo('pas du json'), null);
  assert.strictEqual(L.parseAdvice('{"note":" Salut "}'), 'Salut');
});


/* Prise progressive avec dose en mg : une gélule par prise pour le stock */
(function () {
  var assert = require('assert'), L = require('../logic.js');
  var d = L.emptyData();
  var drug = L.newDrug({ id: 'p', name: 'Sertraline', slots: ['morning'], stock: { count: 10, asOf: new Date(2026, 9, 1).getTime() },
    steps: [{ until: '2026-10-05', doses: { morning: 1 }, dose: '25 mg' }, { until: '', doses: { morning: 1 }, dose: '50 mg' }] });
  d.drugs.push(drug); d.slots.morning.enabled = true; d.slots.morning.notify = true;
  var day1 = new Date(2026, 9, 3).getTime(), day2 = new Date(2026, 9, 8).getTime();
  assert.strictEqual(L.slotDrugs(d, 'morning', day1)[0].label, '25 mg');
  assert.strictEqual(L.slotDrugs(d, 'morning', day2)[0].label, '50 mg');
  assert.ok(/25 mg matin jusqu/.test(L.posologyText(drug)) && /puis 50 mg matin/.test(L.posologyText(drug)), L.posologyText(drug));
  var DD = L.emptyData();
  [2, 3, 4, 5].forEach(function (k) { var x = new Date(2026, 9, k, 9).getTime(); L.markTaken(DD, 'morning', x, x); });
  assert.strictEqual(L.stockAt(drug, new Date(2026, 9, 6).getTime(), DD), 6);
  assert.strictEqual(L.stockAt(drug, new Date(2026, 9, 6).getTime(), L.emptyData()), 10);
  console.log('prise progressive en mg : ok');
})();

/* Prises « si besoin » : elles retirent des comprimés du stock, en plus de la posologie régulière */
(function () {
  var assert = require('assert'), L = require('../logic.js');
  var d = L.emptyData(), asOf = new Date(2026, 9, 1, 9).getTime();
  var dol = L.newDrug({ id: 'x', name: 'Doliprane', stock: { count: 16, asOf: asOf } });
  var alp = L.newDrug({ id: 'y', name: 'Alprazolam', slots: ['evening'], steps: [{ until: '', doses: { evening: 1 } }], stock: { count: 30, asOf: asOf } });
  d.drugs.push(dol, alp);
  d.meds.push({ id: 'a', name: 'Doliprane', ts: asOf + 3600000, dose: '1 g', qty: 2 });
  d.meds.push({ id: 'b', name: 'doliprane 1000', ts: asOf + 7200000, dose: '2 comprimés' });
  d.meds.push({ id: 'c', name: 'Doliprane', ts: asOf + 9000000, dose: '1 g' });
  d.meds.push({ id: 'e', name: 'Alprazolam', ts: new Date(2026, 9, 3, 15).getTime(), dose: '0,25 mg', qty: 1 });
  d.meds.push({ id: 'f', name: 'Doliprane', ts: asOf - 3600000, dose: '1 g', qty: 5 });
  var now = new Date(2026, 9, 5, 12).getTime();
  assert.strictEqual(L.medQty({ dose: '2 comprimés' }), 2);
  assert.strictEqual(L.medQty({ dose: '1 g' }), 1);
  assert.strictEqual(L.stockAt(dol, now, d), 16 - 2 - 2 - 1);
  assert.strictEqual(L.stockAt(dol, now), 16);
  assert.strictEqual(L.stockAt(alp, now, d), 30 - 1); /* la prise régulière ne se retire que lorsqu’elle est confirmée */
  assert.strictEqual(L.stockInfo(dol, now, d).daysLeft, null);
  assert.ok(L.stockInfo(dol, now, d).remaining === 11 && !L.stockInfo(dol, now, d).low);
  assert.strictEqual(L.matchDrug(d, 'Doliprane 1000').id, 'x');
  assert.strictEqual(L.matchDrug(d, 'Dolipra'), null);
  console.log('stock des prises si besoin : ok');
})();

/* « Fait » : une prise confirmée retire tout de suite ses comprimés du stock ; sans « Fait », rien n'est retiré */
(function () {
  var assert = require('assert'), L = require('../logic.js');
  var d = L.emptyData(), day = new Date(2026, 9, 5, 15).getTime();
  var drug = L.newDrug({ id: 'z', name: 'Sertraline', slots: ['morning'], steps: [{ until: '', doses: { morning: 1 } }], stock: { count: 10, asOf: new Date(2026, 9, 1).getTime() } });
  d.drugs.push(drug);
  assert.strictEqual(L.stockAt(drug, day, d), 10);
  assert.strictEqual(L.takenOn(d, 'morning', day), null);
  var r = L.markTaken(d, 'morning', day, day);
  assert.strictEqual(L.markTaken(d, 'morning', day, day + 1).id, r.id);
  assert.strictEqual(d.taken.length, 1);
  assert.strictEqual(L.stockAt(drug, day, d), 9);
  /* le lendemain : toujours 9 (pas de retrait pour une prise non confirmée, pas de double retrait) */
  var next = new Date(2026, 9, 6, 15).getTime();
  assert.strictEqual(L.stockAt(drug, next, d), 9);
  assert.strictEqual(L.stockInfo(drug, day, d).remaining, 9);
  /* durée restante : aujourd'hui est déjà fait, restent 9 prises de demain au 14 */
  assert.strictEqual(L.stockInfo(drug, day, d).daysLeft, 10);
  L.unmarkTaken(d, 'morning', day);
  assert.strictEqual(L.stockAt(drug, day, d), 10);
  assert.strictEqual(L.takenOn(d, 'morning', day), null);
  var n = L.normalizeImported({ taken: [{ slot: 'morning', day: 1, ts: 2 }, { slot: 'x', day: 1, ts: 2 }] });
  assert.strictEqual(n.taken.length, 1);
  console.log('prise faite : ok');
})();

/* Prise intermittente */
(function () {
  var assert = require('assert'), L = require('../logic.js');
  var t = function (y, m, dd) { return new Date(y, m, dd, 12).getTime(); };
  var mk = function (every, stockCount) {
    return L.newDrug({ id: 'i', name: 'Interm', slots: ['morning'], steps: [{ until: '', doses: { morning: 1 } }], every: every,
      stock: { count: stockCount == null ? 10 : stockCount, asOf: t(2026, 9, 1) } });
  };
  var d2 = mk({ n: 2, unit: 'days', from: '2026-10-01' });
  assert.ok(L.dueOn(d2, t(2026, 9, 1)) && !L.dueOn(d2, t(2026, 9, 2)) && L.dueOn(d2, t(2026, 9, 3)));
  assert.ok(!L.dueOn(d2, t(2026, 8, 29)));
  assert.strictEqual(L.dailyDose(d2, t(2026, 9, 2)), 0);
  assert.strictEqual(L.dailyDose(d2, t(2026, 9, 3)), 1);
  /* stock : prises les 3, 5, 7 -> consommées avant le 8 = 3 */
  var D2 = L.emptyData(); [3, 5, 7].forEach(function (k) { L.markTaken(D2, 'morning', t(2026, 9, k), t(2026, 9, k)); });
  assert.strictEqual(L.stockAt(d2, t(2026, 9, 8), D2), 7);
  assert.strictEqual(L.stockAt(d2, t(2026, 9, 8), L.emptyData()), 10);
  var w = mk({ n: 1, unit: 'weeks', from: '2026-10-01' });
  assert.ok(L.dueOn(w, t(2026, 9, 8)) && !L.dueOn(w, t(2026, 9, 9)));
  var m = mk({ n: 1, unit: 'months', from: '2026-01-31' });
  assert.ok(L.dueOn(m, t(2026, 1, 28)) && L.dueOn(m, t(2026, 2, 31)) && !L.dueOn(m, t(2026, 1, 27)));
  var y = mk({ n: 1, unit: 'years', from: '2025-10-16' });
  assert.ok(L.dueOn(y, t(2026, 9, 16)) && !L.dueOn(y, t(2026, 9, 17)));
  assert.strictEqual(L.posologyText(d2).slice(-16), 'tous les 2 jours');
  assert.strictEqual(L.cleanEvery({ n: 0, unit: 'days', from: '2026-10-01' }), null);
  var info = L.stockInfo(mk({ n: 2, unit: 'days', from: '2026-10-01' }, 10), t(2026, 9, 10), null);
  assert.strictEqual(info.remaining, 10);
  assert.strictEqual(info.daysLeft, 20);
  assert.strictEqual(L.normalizeImported({ drugs: [{ name: 'A', every: { n: 3, unit: 'weeks', from: '2026-10-01' } }, { name: 'B', every: { n: 3, unit: 'x' } }] }).drugs.map(function (z) { return !!z.every; }).join(), 'true,false');
  console.log('prise intermittente : ok');
})();

/* Prochaine prise */
(function () {
  var assert = require('assert'), L = require('../logic.js');
  var t = function (dd, h) { return new Date(2026, 9, dd, h || 12).getTime(); };
  var d = L.emptyData();
  var drug = L.newDrug({ id: 'n', name: 'N', slots: ['morning'], steps: [{ until: '', doses: { morning: 1 } }], every: { n: 2, unit: 'days', from: '2026-10-01' } });
  d.drugs.push(drug);
  assert.strictEqual(L.nextDose(drug, t(9), d), L.startOfDay(t(9)));
  L.markTaken(d, 'morning', t(9), t(9));
  assert.strictEqual(L.nextDose(drug, t(9), d), L.startOfDay(t(11)));
  assert.strictEqual(L.nextDose(drug, t(10), d), L.startOfDay(t(11)));
  assert.strictEqual(L.nextDose(L.newDrug({ name: 'x' }), t(9), d), null);
  console.log('prochaine prise : ok');
})();

t('archivage d\'un traitement', function () {
  var D = L.emptyData();
  D.diseases.push({ id: 'dz', name: 'Migraine', symptoms: [], diagnosed: '', note: '' });
  var d = L.newDrug({ name: 'Zolpi', strength: '10 mg', slots: ['morning'], diseaseIds: ['dz'], icon: 'gelule', stock: { count: 10, asOf: day(-3) },
    steps: [{ until: '', doses: { morning: 2 } }] });
  D.drugs.push(d);
  L.markTaken(D, 'morning', day(-2), day(-2));
  var rec = L.archiveDrug(D, d.id, now);
  assert.strictEqual(D.drugs.length, 0);
  assert.strictEqual(D.oldDrugs.length, 1);
  assert.strictEqual(rec.stockLeft, 8);
  assert.deepStrictEqual(rec.diseaseNames, ['Migraine']);
  assert.strictEqual(rec.icon, 'gelule');
  assert.strictEqual(rec.steps[0].doses.morning, 2);
  /* aller-retour par sauvegarde */
  var N = L.normalizeImported(JSON.parse(JSON.stringify(D)));
  assert.strictEqual(N.oldDrugs[0].stockLeft, 8);
  assert.strictEqual(N.oldDrugs[0].stoppedAt, now);
  var back = L.restoreDrug(D, d.id, now);
  assert.strictEqual(D.oldDrugs.length, 0);
  assert.strictEqual(back.stock.count, 8);
  assert.deepStrictEqual(back.diseaseIds, ['dz']);
  assert.strictEqual(L.cleanIcon('<x>'), '');
});

t('stock par dosage : 100 mg = 2×50 mg, sans gâchis', function () {
  var D0 = L.emptyData();
  var d = L.newDrug({ id: 'sx', name: 'Sertraline', strength: '100 mg', slots: ['noon'], steps: [{ until: '', doses: { noon: 1 } }],
    stock: { asOf: day(-1), lots: [{ id: 'a', strength: '100 mg', count: 10, expiry: '' }, { id: 'b', strength: '50 mg', count: 5, expiry: '' }] } });
  D0.drugs.push(d);
  /* les 50 mg (restes) d'abord : 2×50 aujourd'hui et demain, puis le 5e 50 mg reste seul -> 100 mg */
  var list = L.slotDrugs(D0, 'noon', day(0), now);
  assert.strictEqual(list[0].take, '2×50 mg');
  var s = L.stockInfo(d, now, D0);
  assert.strictEqual(s.daysLeft, 12); /* 2 jours en 2×50, puis 10 en 1×100 */
  assert.strictEqual(L.slotDrugs(D0, 'noon', day(2), now)[0].take, ''); /* 1 comprimé de 100 mg = affichage normal */
  /* prise confirmée : retire 2×50 */
  L.markTaken(D0, 'noon', day(0), now);
  var lots = L.lotsAt(d, now + 1000, D0);
  assert.strictEqual(lots[1].count, 3);
  assert.strictEqual(lots[0].count, 10);
});

t('stock par dosage : 50 de 20 mg et 30 de 10 mg pour 30 mg par jour', function () {
  var d = L.newDrug({ name: 'X', strength: '30 mg', slots: ['morning'], steps: [{ until: '', doses: { morning: 1 } }],
    stock: { asOf: day(-1), lots: [{ strength: '20 mg', count: 50 }, { strength: '10 mg', count: 30 }] } });
  var s = L.stockInfo(d, now, L.emptyData());
  /* 10 mg d'abord : 30 jours de 3×10, puis 20 mg : 20+? impossible seul (20 ne fait pas 30) -> arrêt */
  assert.strictEqual(s.daysLeft, 10);
  var e = L.newDrug({ name: 'Y', strength: '30 mg', slots: ['morning'], steps: [{ until: '', doses: { morning: 1 } }],
    stock: { asOf: day(-1), lots: [{ strength: '20 mg', count: 50 }, { strength: '10 mg', count: 30 }, { strength: '30 mg', count: 0 }] } });
  assert.strictEqual(L.stockInfo(e, now, L.emptyData()).daysLeft, 10);
});

t('péremption : un lot périmé n’est plus compté', function () {
  var exp = L.ymd(day(3)).slice(0, 7);
  var d = L.newDrug({ name: 'Z', strength: '10 mg', slots: ['evening'], steps: [{ until: '', doses: { evening: 1 } }],
    stock: { asOf: day(-1), lots: [{ strength: '10 mg', count: 100, expiry: L.ymd(day(3)) }] } });
  var s = L.stockInfo(d, now, L.emptyData());
  assert.strictEqual(s.daysLeft, 4);
  assert.strictEqual(s.expiringSoon.length, 1);
  assert.strictEqual(L.fmtExpiry({ expiry: '2027-12' }), '12/2027');
  assert.strictEqual(L.ymd(L.expiryDay({ expiry: '2027-02' })), '2027-02-28');
  assert(exp);
});

t('ancien stock (sans lots) toujours lu', function () {
  var d = L.newDrug({ name: 'W', strength: '50 mg', slots: ['morning'], steps: [{ until: '', doses: { morning: 0.5 } }], stock: { count: 10, asOf: day(-1) } });
  assert.strictEqual(L.stockInfo(d, now, L.emptyData()).daysLeft, 20);
  assert.strictEqual(L.slotDrugs({ drugs: [d] }, 'morning', day(0), now)[0].take, '½×50 mg');
  var N = L.normalizeImported({ drugs: [{ name: 'A', strength: '5 mg', stock: { asOf: 1, lots: [{ strength: '5mg', count: '3', expiry: 'bad' }] } }] });
  assert.strictEqual(N.drugs[0].stock.count, 3);
  assert.strictEqual(N.drugs[0].stock.lots[0].strength, '5 mg');
  assert.strictEqual(N.drugs[0].stock.lots[0].expiry, '');
});

t('rappels multiples, prise faite et délivrance hebdomadaire', function () {
  var data = L.emptyData();
  data.drugs.push(L.newDrug({ name: 'S', slots: ['evening'], steps: [{ until: '', doses: { evening: 1 } }] }));
  data.slots.evening.notify = true; data.slots.evening.time = '20:00'; data.slots.evening.repeats = [30, 10, 10, 'x'];
  var up = L.upcomingNotifications(data, now, 1);
  assert.deepStrictEqual(up[0].repeats, [10, 30]);
  L.markTaken(data, 'evening', now, now);
  assert(L.upcomingNotifications(data, now, 1).every(function (x) { return x.extra.day !== L.startOfDay(now); }));
  /* ancien réglage « repeat » */
  assert.deepStrictEqual(L.slotRepeats({ repeat: 10 }), [10]);
  /* heure passée mais rappel répété encore à venir */
  var d2 = L.emptyData(); d2.drugs = data.drugs; d2.slots.morning.notify = true; d2.slots.morning.time = '11:50'; d2.slots.morning.repeats = [30];
  d2.drugs[0].slots = ['morning']; d2.drugs[0].steps = [{ until: '', doses: { morning: 1 } }];
  var u2 = L.upcomingNotifications(d2, now, 1);
  assert(u2.length === 2 && u2[0].past && !u2[1].past);
  var p = L.emptyData();
  p.pharmacy.push({ id: 'w', name: 'p', ts: day(-2), rx: 'weekly', items: [] });
  assert.strictEqual(L.pharmacyReminders(p, now)[0].daysLeft, 4); /* la veille de la délivrance suivante */
  assert.strictEqual(L.guessRx('délivrance hebdo'), 'weekly');
});

t('changement de traitement noté -> onglet Traitements', function () {
  var D = L.emptyData();
  var r = L.applyTreatmentChange(D, { name: 'Sertraline', how: 'Début', detail: '50 mg le midi', ts: day(-10) }, now);
  assert.strictEqual(r.action, 'added'); assert.strictEqual(D.drugs[0].strength, '50 mg');
  D.drugs[0].slots = ['noon']; D.drugs[0].steps = [{ until: '', doses: { noon: 1 } }];
  r = L.applyTreatmentChange(D, { name: 'Sertraline', how: 'Dose modifiée', detail: 'de 50 mg à 100 mg', ts: day(0) }, now);
  assert.strictEqual(r.action, 'dose'); assert.strictEqual(D.drugs[0].strength, '100 mg');
  /* prise progressive : l'étape en cours s'arrête la veille */
  D.drugs[0].steps = [{ until: L.ymd(day(5)), doses: { noon: 1 }, dose: '50 mg' }, { until: '', doses: { noon: 1 }, dose: '75 mg' }];
  L.applyTreatmentChange(D, { name: 'Sertraline', how: 'Dose modifiée', detail: '100 mg', ts: day(0) }, now);
  assert.strictEqual(D.drugs[0].steps.length, 2);
  assert.strictEqual(D.drugs[0].steps[0].until, L.ymd(day(-1)));
  assert.strictEqual(L.activeStep(D.drugs[0], L.startOfDay(day(0))).dose, '100 mg');
  r = L.applyTreatmentChange(D, { name: 'sertraline', how: 'Arrêt', detail: '', ts: day(0) }, now);
  assert.strictEqual(r.action, 'stopped'); assert.strictEqual(D.drugs.length, 0); assert.strictEqual(D.oldDrugs.length, 1);
  r = L.applyTreatmentChange(D, { name: 'Sertraline', how: 'Début', detail: '', ts: day(1) }, now);
  assert.strictEqual(r.action, 'restored'); assert.strictEqual(D.drugs.length, 1);
  assert.strictEqual(L.applyTreatmentChange(D, { name: 'Sertraline', how: 'Autre', detail: 'à prendre au repas' }, now).action, 'none');
});

t('rappel de médicament périmé et « jetés »', function () {
  var D = L.emptyData();
  var d = L.newDrug({ id: 'p1', name: 'Sertraline', strength: '100 mg', stock: { asOf: day(-1), lots: [{ id: 'a', strength: '50 mg', count: 9, expiry: L.ymd(day(2)) }, { id: 'b', strength: '100 mg', count: 28 }] } });
  D.drugs.push(d);
  var up = L.upcomingNotifications(D, now, 3).filter(function (x) { return x.kind === 'expiry'; });
  assert.strictEqual(up.length, 1);
  assert.strictEqual(L.ymd(up[0].ts), L.ymd(day(3)));
  assert(up[0].body.indexOf('9 comprimés de 50 mg') >= 0);
  D.pharmacySettings.expiry = false;
  assert.strictEqual(L.upcomingNotifications(D, now, 3).filter(function (x) { return x.kind === 'expiry'; }).length, 0);
  L.discardLot(d, 'a', now, D);
  assert.strictEqual(L.stockAt(d, now, D), 28);
});

t('péremption : rappel chaque jour selon le stock réel', function () {
  var D = L.emptyData();
  D.drugs = [L.newDrug({ id: 'x', name: 'Sertraline', strength: '100 mg', slots: ['noon'], steps: [{ until: '', doses: { noon: 1 } }],
    stock: { asOf: day(-1), lots: [{ id: 'a', strength: '100 mg', count: 28 }, { id: 'b', strength: '50 mg', count: 3, expiry: L.ymd(day(-2)) }, { id: 'c', strength: '50 mg', count: 4, expiry: L.ymd(day(1)) }] } })];
  var r = L.expiredReminders(D, now, 3);
  /* lot b : jours 0..3 ; lot c : à partir du jour 2 */
  assert.strictEqual(r.filter(function (x) { return x.lot.id === 'b'; }).length, 4);
  assert.strictEqual(r.filter(function (x) { return x.lot.id === 'c'; }).length, 2);
  var n = L.upcomingNotifications(D, now, 3).filter(function (x) { return x.kind === 'expiry'; });
  assert(n.length >= 3 && n.length <= 4);
  /* une seule notif par jour, qui regroupe */
  assert(n.some(function (x) { return x.title.indexOf('Médicaments') === 0; }));
  /* lot épuisé -> plus rien pour lui */
  D.drugs[0].stock.lots[1].count = 0;
  assert.strictEqual(L.expiredReminders(D, now, 3).filter(function (x) { return x.lot.id === 'b'; }).length, 0);
});

t('périmés : boutons Fait / Rappel demain, bannière, prises en retard', function () {
  var D = L.emptyData();
  D.drugs = [L.newDrug({ id: 'x', name: 'Alprazolam', strength: '0,25 mg', slots: ['evening'], steps: [{ until: '', doses: { evening: 1 } }],
    stock: { asOf: day(-1), lots: [{ id: 'a', strength: '0,25 mg', count: 20 }, { id: 'b', strength: '0,25 mg', count: 5, expiry: L.ymd(day(-3)) }] } })];
  var b = L.expiryBanner(D, now);
  assert(b && b.extra.lots.length === 1 && b.body.indexOf('5 comprimés') >= 0);
  var n = L.upcomingNotifications(D, now, 2).filter(function (x) { return x.kind === 'expiry'; });
  assert(n.length === 2 && n[0].extra.key.indexOf('expiry:') === 0); /* 9 h aujourd'hui déjà passé */
  D.pharmacySettings.time = '18:00';
  assert.strictEqual(L.upcomingNotifications(D, now, 2).filter(function (x) { return x.kind === 'expiry'; }).length, 3);
  /* Rappel demain : plus de bannière ni de notif aujourd'hui */
  D.expiryMute = L.startOfDay(now);
  assert.strictEqual(L.expiryBanner(D, now), null);
  assert.strictEqual(L.upcomingNotifications(D, now, 2).filter(function (x) { return x.kind === 'expiry'; }).length, 2);
  /* Fait : retirés du stock */
  assert.strictEqual(L.discardLots(D, b.extra.lots, now), 1);
  assert.strictEqual(L.stockAt(D.drugs[0], now, D), 20);
  D.expiryMute = null;
  assert.strictEqual(L.expiryBanner(D, now), null);
  /* prise en retard */
  D.slots.evening.time = '11:00';
  assert.strictEqual(L.lateSlots(D, now).length, 1);
  L.markTaken(D, 'evening', now, now);
  assert.strictEqual(L.lateSlots(D, now).length, 0);
});

t('sauvegarde coupée : on récupère ce qui est complet', function () {
  var full = JSON.stringify({ taken: [{ id: 'a', slot: 'morning', day: day(0), ts: day(0) }], symptoms: [{ id: 's1', name: 'Maux de tête', ts: day(-1), note: 'a "b" } ]' }, { id: 's2', name: 'Mal de dos', ts: day(-2) }], drugs: [] });
  var cut = full.slice(0, full.indexOf('s2') + 5);
  assert.strictEqual(L.repairTruncatedJson(full).cut, false);
  var r = L.repairTruncatedJson(cut);
  assert(r && r.cut);
  var d = L.normalizeImported(r.obj);
  assert.strictEqual(d.taken.length, 1); assert.strictEqual(d.symptoms.length, 1); assert.strictEqual(d.symptoms[0].note, 'a "b" } ]');
  assert.strictEqual(L.repairTruncatedJson('bonjour'), null);
});

t('symptôme : les prises du traitement de fond (heure réelle) sont des pistes', function () {
  var D = L.emptyData();
  D.drugs = [L.newDrug({ name: 'Arava', strength: '20 mg', slots: ['morning'], steps: [{ until: '', doses: { morning: 1 } }] }),
             L.newDrug({ name: 'L-thyroxin', strength: '75 µg', slots: ['morning'], steps: [{ until: '', doses: { morning: 1 } }] }),
             L.newDrug({ name: 'Slinda', strength: '4 mg', slots: ['evening'], steps: [{ until: '', doses: { evening: 1 } }] })];
  var d0 = L.startOfDay(day(-1));
  L.markTaken(D, 'morning', d0, d0 + 8 * 3600000 + 2 * 60000);   /* 08:02 */
  L.markTaken(D, 'evening', d0, d0 + 20 * 3600000);              /* 20:00 */
  D.symptoms.push({ id: 's', name: 'Maux de tête', ts: d0 + 14 * 3600000 });  /* 14:00 */
  var ev = L.intakeEvents(D);
  assert.strictEqual(ev.filter(function (e) { return e.daily; }).length, 3);
  var c = L.causesFor(D, 'Maux de tête', now, L.analyze(D, 6, now), 6);
  var labels = c.map(function (x) { return x.label; });
  assert(labels.indexOf('Arava 20 mg') >= 0 && labels.indexOf('L-thyroxin 75 µg') >= 0, labels);
  assert(labels.indexOf('Slinda 4 mg') < 0); /* pris après */
  assert(/08:02/.test(c[0].why) && /14:00/.test(c[0].why));
  /* hors fenêtre de 6 h : plus une piste */
  D.symptoms[0].ts = d0 + 15 * 3600000;
  assert.strictEqual(L.causesFor(D, 'Maux de tête', now, null, 6).length, 0);
});

t('chat : « à 8h02 j’ai pris Arava et L-thyroxine » valide la prise du matin à 8 h 02', function () {
  var D = L.emptyData();
  D.drugs = [L.newDrug({ name: 'Arava', slots: ['morning'], steps: [{ until: '', doses: { morning: 1 } }] }),
             L.newDrug({ name: 'L-thyroxin', slots: ['morning'], steps: [{ until: '', doses: { morning: 1 } }] })];
  var t802 = L.startOfDay(now) + 8 * 3600000 + 120000;
  var r = L.dailyFromReported(D, [{ name: 'arava', ts: t802 }, { name: 'L-Thyroxine', ts: t802 }, { name: 'Doliprane', ts: t802 }]);
  assert.strictEqual(r.slots.length, 1); assert.strictEqual(r.slots[0].ts, t802); assert.deepStrictEqual(r.rest, [2]);
  /* un seul des deux : on ne valide pas toute la prise */
  assert.strictEqual(L.dailyFromReported(D, [{ name: 'Arava', ts: t802 }]).slots.length, 0);
});

t('diagnostic : calendrier et maladies synchronisés dans les deux sens', function () {
  var D = L.emptyData();
  /* saisie -> maladie */
  var e = { id: 'g1', name: 'Fibromyalgie', ts: day(-10), note: '' };
  D.diagnoses.push(e);
  assert.strictEqual(L.applyDiagnosis(D, e).action, 'added');
  assert.strictEqual(D.diseases[0].diagnosed, L.ymd(day(-10)));
  /* saisie déplacée -> date de la maladie changée */
  e.ts = day(-12); L.applyDiagnosis(D, e);
  assert.strictEqual(D.diseases[0].diagnosed, L.ymd(day(-12)));
  /* maladie : date changée -> saisie déplacée */
  D.diseases[0].diagnosed = L.ymd(day(-20));
  assert.strictEqual(L.diseaseToCalendar(D, D.diseases[0], now), 'moved');
  assert.strictEqual(L.startOfDay(D.diagnoses[0].ts), L.startOfDay(day(-20)));
  /* maladie : date effacée -> saisie retirée */
  D.diseases[0].diagnosed = '';
  assert.strictEqual(L.diseaseToCalendar(D, D.diseases[0], now), 'removed');
  assert.strictEqual(D.diagnoses.length, 0);
  /* nouvelle maladie avec date -> saisie créée */
  var m = { id: 'm2', name: 'Asthme', diagnosed: '2020-05-04', symptoms: [] };
  D.diseases.push(m);
  assert.strictEqual(L.diseaseToCalendar(D, m, now), 'added');
  var g = D.diagnoses[0];
  assert.strictEqual(L.ymd(g.ts), '2020-05-04'); assert.strictEqual(g.diseaseId, 'm2');
  /* saisie supprimée -> date effacée */
  D.diagnoses = []; L.diagnosisRemoved(D, g);
  assert.strictEqual(m.diagnosed, '');
  /* démarrage : maladies déjà datées -> saisies créées */
  var E = L.emptyData(); E.diseases.push({ id: 'x', name: 'Migraine', diagnosed: '2019-03-14', symptoms: [] });
  assert(L.syncDiagnoses(E, now)); assert.strictEqual(E.diagnoses.length, 1);
  assert(!L.syncDiagnoses(E, now));
});

t('saisies prévues : rappel le moment venu, rien ne compte avant', function () {
  var D = L.emptyData();
  D.drugs = [L.newDrug({ name: 'Doliprane', strength: '1 g', stock: { count: 10, asOf: day(-1) } })];
  D.planned.push({ id: 'p1', kind: 'medication', name: 'Doliprane', ts: now + 3600000, dose: '1 g' });
  D.planned.push({ id: 'p2', kind: 'note', name: 'Rendez-vous', ts: now - 60000, text: 'neuro' });
  var n = L.upcomingNotifications(D, now, 2).filter(function (x) { return x.kind === 'planned'; });
  assert.strictEqual(n.length, 1); assert.strictEqual(n[0].extra.key, 'plan:p1'); assert.strictEqual(n[0].title, 'Médicament à prendre');
  assert.strictEqual(L.stockAt(D.drugs[0], now + 7200000, D), 10); /* pas encore confirmée */
  assert.strictEqual(L.plannedDue(D, now).length, 1);
  var byDay = L.entriesByDay(D);
  assert(byDay[L.startOfDay(now)].items.some(function (x) { return x.planned; }));
  D.settings.confirmPlanned = false;
  assert.strictEqual(L.upcomingNotifications(D, now, 2).filter(function (x) { return x.kind === 'planned'; }).length, 0);
  /* chat : date future acceptée seulement si autorisé */
  var raw = JSON.stringify({ reply: 'ok', events: [{ type: 'note', name: 'RDV', when: L.toLocalInput(now + 2 * 86400000) }] });
  assert(L.parseChatResponse(raw, now, true).events[0].ts > now);
  assert(L.parseChatResponse(raw, now, false).events[0].ts === now);
});

t('anciens médicaments : péremption vérifiée et « Fait » les retire', function () {
  var D = L.emptyData();
  D.oldDrugs.push({ id: 'o1', name: 'Tramadol', strength: '50 mg', stoppedAt: day(-60), slots: [], steps: [{ until: '', doses: {} }],
    stockLeft: 12, lotsLeft: [{ id: 'a', strength: '50 mg', count: 8, expiry: L.ymd(day(-5)) }, { id: 'b', strength: '50 mg', count: 4, expiry: '2030-01' }] });
  var b = L.expiryBanner(D, now);
  assert(b && /Tramadol \(ancien traitement\) : 8 comprimés/.test(b.body));
  assert.strictEqual(L.discardLots(D, b.extra.lots, now), 1);
  assert.strictEqual(D.oldDrugs[0].stockLeft, 4);
  assert.strictEqual(L.expiryBanner(D, now), null);
  /* réglages des rappels dans la sauvegarde */
  var N = L.normalizeImported({ slots: { morning: { time: '07:45', repeats: [10, 30] } }, settings: { confirmPlanned: false, apiKey: 'x' } });
  assert.strictEqual(N.slots.morning.time, '07:45'); assert.deepStrictEqual(N.slots.morning.repeats, [10, 30]);
  assert.strictEqual(N.settings.confirmPlanned, false); assert.strictEqual(N.settings.apiKey, undefined);
});

t('stock : affiché et utilisé par péremption la plus proche', function () {
  var D = L.emptyData();
  var d = L.newDrug({ id: 'c', name: 'Célébrex', strength: '100 mg',
    stock: { asOf: day(-1), lots: [{ id: 'a', strength: '100 mg', count: 96, expiry: '2027-10' }, { id: 'b', strength: '100 mg', count: 30, expiry: '2027-04' }, { id: 'c', strength: '100 mg', count: 30, expiry: '2028-05' }] } });
  D.drugs.push(d);
  var s = L.stockInfo(d, now, D);
  assert.deepStrictEqual(s.lots.map(function (l) { return l.expiry; }), ['2027-04', '2027-10', '2028-05']);
  /* une prise « si besoin » : retirée du lot qui périme le plus tôt */
  D.meds.push({ id: 'm', name: 'Célébrex', ts: now - 1000, dose: '100 mg' });
  var lots = L.lotsAt(d, now, D);
  assert.strictEqual(lots.filter(function (l) { return l.id === 'b'; })[0].count, 29);
  assert.strictEqual(lots.filter(function (l) { return l.id === 'a'; })[0].count, 96);
});

t('sauvegarde en plusieurs parties : rien ne se perd', function () {
  var D = L.emptyData();
  for (var i = 0; i < 300; i++) D.symptoms.push({ id: 's' + i, name: 'Maux de tête', ts: day(-i), note: 'note ' + i });
  for (var j = 0; j < 200; j++) D.taken.push({ id: 't' + j, slot: 'morning', day: L.startOfDay(day(-j)), ts: day(-j) });
  D.drugs.push(L.newDrug({ name: 'Sertraline', strength: '100 mg' }));
  D.slots.morning.time = '07:45';
  var parts = L.splitBackup(JSON.parse(JSON.stringify(D)), 8000);
  assert(parts.length > 3);
  parts.forEach(function (p) { assert(p.length <= 9000); JSON.parse(p); });
  var M = L.emptyData();
  parts.forEach(function (p) {
    var d = L.normalizeImported(JSON.parse(p));
    ['symptoms', 'taken', 'drugs'].forEach(function (k) { var have = {}; M[k].forEach(function (x) { have[x.id] = 1; }); d[k].forEach(function (x) { if (!have[x.id]) M[k].push(x); }); });
  });
  assert.strictEqual(M.symptoms.length, 300); assert.strictEqual(M.taken.length, 200); assert.strictEqual(M.drugs.length, 1);
  assert(/"slots"/.test(parts[0]) && /07:45/.test(parts[0]));
});

t('délivrance : mensuelle, trimestrielle et « Autre »', function () {
  assert.strictEqual(L.rxInfo({ rx: 'monthly' }).days, 21);
  assert.strictEqual(L.rxInfo({ rx: 'quarterly' }).days, 80);
  var w = L.rxInfo({ rx: 'weekly' });
  assert.strictEqual(w.days, 7); assert(w.delivery); assert.strictEqual(w.key, 'custom:1week');
  assert.strictEqual(L.rxInfo({ rx: 'custom', every: { n: 2, unit: 'week' } }).days, 14);
  var m = L.rxInfo({ rx: 'custom', every: { n: 6, unit: 'month' } });
  assert(!m.delivery); assert.strictEqual(m.label, 'Ordonnance de 6 mois');
  assert.strictEqual(L.rxInfo({ rx: 'custom', every: { n: 1, unit: 'year' } }).label, 'Ordonnance de 1 an');
  /* rappel une semaine avant la fin, pour tous (la veille pour 1 semaine) */
  var v0 = new Date(2026, 0, 10, 15).getTime();
  function rem(v) { var d = new Date(L.reminderDay(Object.assign({ ts: v0 }, v))); return d.getMonth() + 1 + '/' + d.getDate(); }
  assert.strictEqual(rem({ rx: 'monthly' }), '2/3');
  assert.strictEqual(rem({ rx: 'quarterly' }), '4/3');
  assert.strictEqual(rem({ rx: 'weekly' }), '1/16');
  assert.strictEqual(rem({ rx: 'custom', every: { n: 2, unit: 'week' } }), '1/17');
  assert.strictEqual(rem({ rx: 'custom', every: { n: 6, unit: 'month' } }), '7/3');
  assert.strictEqual(rem({ rx: 'custom', every: { n: 1, unit: 'year' } }), '1/3');
  /* un ancien passage « hebdomadaire » et un « Autre : 1 semaine » = même rappel */
  var r = L.pharmacyReminders({ pharmacy: [{ ts: day(-1), rx: 'weekly' }, { ts: day(-5), rx: 'custom', every: { n: 1, unit: 'week' } }] }, now);
  assert.strictEqual(r.length, 1); assert.strictEqual(r[0].visit.ts, day(-1));
});

t('prise du coucher', function () {
  var data = L.emptyData();
  assert(data.slots.bedtime && data.slots.bedtime.enabled === false);
  data.slots.bedtime.enabled = true; data.slots.bedtime.notify = true; data.slots.bedtime.time = '22:30';
  data.drugs.push(L.newDrug({ name: 'Mélatonine', slots: ['bedtime'], steps: [{ until: '', doses: { bedtime: 1 } }] }));
  assert.strictEqual(L.slotDrugs(data, 'bedtime', now).length, 1);
  assert(/coucher 1/.test(L.posologyText(data.drugs[0], now)));
  assert(L.upcomingNotifications(data, now, 1).some(function (n) { return n.extra && n.extra.slot === 'bedtime'; }));
  /* une ancienne sauvegarde sans prise du coucher reçoit la prise par défaut (désactivée) */
  var d = L.normalizeImported({ drugs: [], slots: { morning: { time: '07:00' } } });
  assert(d.slots.bedtime && d.slots.bedtime.enabled === false && d.slots.morning.time === '07:00');
});

t('causes : symptômes connus des maladies, pourcentages, péremptions', function () {
  var D = L.emptyData();
  D.diseases.push({ id: 'f', name: 'Fibromyalgie', symptoms: [] }, { id: 'h', name: 'Hypothyroïdie d’Hashimoto', symptoms: ['Fatigue'] }, { id: 'e', name: 'Endométriose', symptoms: [] });
  D.symptoms.push({ id: 's', name: 'Mal aux jambes', ts: day(-1) });
  var c = L.causesFor(D, 'Mal aux jambes', now, null, 6);
  assert(c.some(function (x) { return x.label === 'Fibromyalgie'; }));
  assert(c.every(function (x) { return x.pct > 0 && x.pct < 100; }));
  var f = L.causesFor(D, 'Fatigue', now, null, 6);
  assert.strictEqual(f[0].label, 'Hypothyroïdie d’Hashimoto'); /* indiqué par toi + connu : en premier */
  assert(f[0].pct >= f[f.length - 1].pct);
  assert(!L.knownDiseaseSymptom('Fibromyalgie', 'Saignement du nez'));
  D.drugs.push(L.newDrug({ name: 'Célébrex', stock: { asOf: day(-1), lots: [{ strength: '100 mg', count: 3, expiry: '2028-05' }, { strength: '100 mg', count: 2, expiry: '2027-04' }] } }));
  var o = L.expiryOverview(D, now);
  assert.strictEqual(o[0].lot.expiry, '2027-04');
  assert(/mois|an/.test(L.untilText(o[0].days)));
  assert.strictEqual(L.untilText(-3), 'périmé depuis 3 jours');
});

console.log(n + ' groupes de tests réussis');

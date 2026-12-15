/* Logique pure (sans interface) : données, calendrier, analyse, lecture des réponses IA.
   Fonctionne dans le navigateur (window.Logic) et dans Node (pour les tests). */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.Logic = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  var HOUR = 3600 * 1000;

  /* Types d'entrées : clé interne -> nom du tableau dans les données */
  var KINDS = ['symptom', 'medication', 'treatment', 'diagnosis', 'pharmacy', 'note'];
  var ARRAY_OF = { symptom: 'symptoms', medication: 'meds', treatment: 'changes', diagnosis: 'diagnoses', pharmacy: 'pharmacy', note: 'notes' };
  var DAYMS = 24 * 3600 * 1000;

  /* ---------- Utilitaires ---------- */

  function normName(s) {
    return String(s == null ? '' : s)
      .toLowerCase()
      .normalize('NFD')
      .replace(/[̀-ͯ]/g, '')
      .replace(/[^a-z0-9]+/g, ' ')
      .trim();
  }

  function uid() {
    return Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
  }

  function pad(n) { return n < 10 ? '0' + n : '' + n; }

  function startOfDay(ts) { var d = new Date(ts); d.setHours(0, 0, 0, 0); return d.getTime(); }

  /* Format "YYYY-MM-DDTHH:MM" en heure locale (pour <input type="datetime-local">) */
  function toLocalInput(ts) {
    var d = new Date(ts);
    return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()) +
      'T' + pad(d.getHours()) + ':' + pad(d.getMinutes());
  }

  var JOURS = ['dimanche', 'lundi', 'mardi', 'mercredi', 'jeudi', 'vendredi', 'samedi'];

  /* Date lisible pour l'IA : "2026-10-12 00:51 (lundi)" */
  function toPromptNow(ts) {
    var d = new Date(ts);
    return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()) + ' ' +
      pad(d.getHours()) + ':' + pad(d.getMinutes()) + ' (' + JOURS[d.getDay()] + ')';
  }

  /* Libellé d'affichage le plus fréquent pour chaque nom normalisé */
  function displayNames(items) {
    var counts = {};
    items.forEach(function (it) {
      var k = normName(it.name);
      if (!k) return;
      counts[k] = counts[k] || {};
      counts[k][it.name] = (counts[k][it.name] || 0) + 1;
    });
    var out = {};
    Object.keys(counts).forEach(function (k) {
      var best = null, bestN = -1;
      Object.keys(counts[k]).forEach(function (label) {
        if (counts[k][label] > bestN) { best = label; bestN = counts[k][label]; }
      });
      out[k] = best;
    });
    return out;
  }

  /* Noms les plus utilisés (pour les boutons de saisie rapide), du plus fréquent au moins fréquent */
  function topNames(items, limit) {
    var counts = {};
    var labels = displayNames(items);
    items.forEach(function (it) {
      var k = normName(it.name);
      if (!k) return;
      counts[k] = (counts[k] || 0) + 1;
    });
    return Object.keys(counts)
      .sort(function (a, b) { return counts[b] - counts[a]; })
      .slice(0, limit || 8)
      .map(function (k) { return labels[k]; });
  }

  /* ---------- Calendrier ---------- */

  /* Cases d'un mois (semaines complètes, lundi en premier). month : 0 à 11.
     Chaque case : { ts (minuit local), day, inMonth } */
  function monthGrid(year, month) {
    var offset = (new Date(year, month, 1).getDay() + 6) % 7;
    var daysInMonth = new Date(year, month + 1, 0).getDate();
    var weeks = Math.ceil((offset + daysInMonth) / 7);
    var cells = [];
    for (var i = 0; i < weeks * 7; i++) {
      var d = new Date(year, month, 1 - offset + i);
      cells.push({ ts: d.getTime(), day: d.getDate(), inMonth: d.getMonth() === month });
    }
    return cells;
  }

  /* Un symptôme peut couvrir plusieurs jours : endTs = fin de la période (jour inclus) */
  function isPeriod(kind, it) {
    return kind === 'symptom' && !!it.endTs && it.endTs > it.ts && startOfDay(it.endTs) > startOfDay(it.ts);
  }

  /* "≈ 1 mois", "12 jours", "3 semaines" */
  function spanText(ts, endTs) {
    var days = dayDiff(endTs, ts) + 1;
    if (days >= 45) { var m = Math.round(days / 30.4); return '≈ ' + m + ' mois'; }
    if (days >= 27) return '≈ 1 mois';
    if (days >= 14 && days % 7 === 0) return (days / 7) + ' semaines';
    return days + (days > 1 ? ' jours' : ' jour');
  }

  /* Le début de ce traitement est-il déjà noté ? */
  function hasStart(data, name) {
    var k = normName(name);
    return (data.changes || []).some(function (c) { return normName(c.name) === k && c.how === 'Début'; });
  }

  function emptyCounts() {
    var c = {};
    KINDS.forEach(function (k) { c[k] = 0; });
    return c;
  }

  /* Regroupe toutes les entrées par jour : { [minuit]: { counts:{symptom,...}, items:[{kind,it}] } } */
  function entriesByDay(data) {
    var map = {};
    KINDS.forEach(function (kind) {
      (data[ARRAY_OF[kind]] || []).forEach(function (it) {
        var first = startOfDay(it.ts);
        var last = isPeriod(kind, it) ? Math.min(startOfDay(it.endTs), addDays(first, 400)) : first;
        var total = dayDiff(last, first) + 1;
        for (var k = first, i = 0; k <= last; k = addDays(k, 1), i++) {
          var e = map[k] || (map[k] = { counts: emptyCounts(), items: [] });
          e.counts[kind]++;
          e.items.push({ kind: kind, it: it, span: total > 1 ? { index: i, total: total, first: i === 0, last: k === last } : null });
        }
      });
    });
    (data.planned || []).forEach(function (it) {
      if (KINDS.indexOf(it.kind) < 0) return;
      var k = startOfDay(it.ts);
      var e = map[k] || (map[k] = { counts: emptyCounts(), items: [] });
      e.counts[it.kind]++;
      e.items.push({ kind: it.kind, it: it, span: null, planned: true });
    });
    Object.keys(map).forEach(function (k) {
      map[k].items.sort(function (a, b) { return a.it.ts - b.it.ts; });
    });
    return map;
  }

  /* ---------- Recherche dichotomique dans une liste triée ---------- */

  /* Y a-t-il une valeur v avec lo < v <= hi ? (arr trié croissant) */
  function hasIn(arr, lo, hi) {
    var a = 0, b = arr.length;
    while (a < b) {
      var m = (a + b) >> 1;
      if (arr[m] <= lo) a = m + 1; else b = m;
    }
    return a < arr.length && arr[a] <= hi;
  }

  /* ---------- Toutes les prises de médicaments, avec leur heure réelle ----------
     - prises « si besoin » notées (data.meds) ;
     - prises du traitement de fond validées avec « Fait » (data.taken) : chaque médicament prévu dans
       cette prise ce jour-là, à l'heure où la prise a été validée (ou dite dans le chat, ex. 8 h 02).
     [{ name, ts, daily }] */
  function intakeEvents(data) {
    var out = [];
    (data.meds || []).forEach(function (m) { if (m && m.name && isFinite(m.ts)) out.push({ name: m.name, ts: m.ts, daily: false }); });
    var all = (data.drugs || []).concat((data.oldDrugs || []).map(function (o) { return Object.assign({ archived: true }, o); }));
    (data.taken || []).forEach(function (rec) {
      if (!rec || !isFinite(rec.ts)) return;
      all.forEach(function (d) {
        if (d.archived && d.stoppedAt && rec.day > d.stoppedAt) return;
        if (!d.steps || !d.slots) return;
        var n = dosesOn(d, rec.day)[rec.slot] || 0;
        if (n > 0) out.push({ name: d.name, ts: rec.ts, daily: true });
      });
    });
    return out.sort(function (a, b) { return a.ts - b.ts; });
  }

  /* ---------- Analyse « symptôme après prise » ---------- */
  /*
    Pour chaque médicament pris occasionnellement :
      - on regarde, pour chaque prise dont la fenêtre est terminée, quels symptômes sont notés
        dans les W heures SUIVANTES ;
      - on écarte les symptômes déjà notés dans les W heures AVANT la prise
        (souvent, c'est justement la raison de la prise) ;
      - on compare à la fréquence « de base » du même symptôme, calculée de la même façon
        sur toutes les périodes de W heures de ton suivi.
  */
  function analyze(data, windowHours, now) {
    var W = windowHours * HOUR;
    now = now || Date.now();
    var symptoms = data.symptoms || [];
    var meds = intakeEvents(data);
    var dailyKeys = {};
    meds.forEach(function (m) { if (m.daily) dailyKeys[normName(m.name)] = true; });

    var symLabels = displayNames(symptoms);
    var medLabels = displayNames(meds);

    var symTimes = {};
    symptoms.forEach(function (s) {
      var k = normName(s.name);
      if (!k) return;
      (symTimes[k] = symTimes[k] || []).push(s.ts);
    });
    Object.keys(symTimes).forEach(function (k) { symTimes[k].sort(function (a, b) { return a - b; }); });

    var all = symptoms.concat(meds).concat(data.changes || []);
    var start = all.length ? Math.min.apply(null, all.map(function (x) { return x.ts; })) : now;

    /* Fréquence de base : parmi les instants s où le symptôme n'était pas présent dans les W heures
       précédentes, part de ceux où il apparaît dans les W heures suivantes. */
    var baselineCache = {};
    function baseline(k) {
      if (k in baselineCache) return baselineCache[k];
      var times = symTimes[k];
      var from = start + W, to = now - W;
      var eligible = 0, hit = 0;
      for (var s = from; s <= to; s += HOUR) {
        if (hasIn(times, s - W - 1, s)) continue; // déjà présent juste avant
        eligible++;
        if (hasIn(times, s, s + W)) hit++;
      }
      var res = eligible >= 24 ? { p: hit / eligible, n: eligible } : null;
      baselineCache[k] = res;
      return res;
    }

    var byMed = {};
    meds.forEach(function (m) {
      var k = normName(m.name);
      if (!k) return;
      (byMed[k] = byMed[k] || []).push(m);
    });

    var result = Object.keys(byMed).map(function (mk) {
      var intakes = byMed[mk].filter(function (m) { return m.ts + W <= now; });
      var pending = byMed[mk].length - intakes.length;
      var perSym = {};
      intakes.forEach(function (m) {
        Object.keys(symTimes).forEach(function (sk) {
          var times = symTimes[sk];
          var after = hasIn(times, m.ts, m.ts + W);
          var before = hasIn(times, m.ts - W - 1, m.ts);
          var e = perSym[sk] = perSym[sk] || { after: 0, before: 0, newAfter: 0, eligible: 0 };
          if (before) e.before++;
          else {
            e.eligible++;
            if (after) e.newAfter++;
          }
          if (after) e.after++;
        });
      });

      var rows = Object.keys(perSym)
        .filter(function (sk) { return perSym[sk].after > 0; })
        .map(function (sk) {
          var e = perSym[sk];
          var b = baseline(sk);
          var pctNew = e.eligible ? e.newAfter / e.eligible : null;
          var ratio = (b && b.p > 0 && pctNew != null) ? pctNew / b.p : null;
          return {
            symptom: symLabels[sk],
            after: e.after,
            alreadyBefore: e.before,
            newAfter: e.newAfter,
            eligible: e.eligible,
            pctNew: pctNew,
            baseline: b ? b.p : null,
            ratio: ratio
          };
        })
        .sort(function (a, b) {
          return (b.newAfter - a.newAfter) || ((b.ratio || 0) - (a.ratio || 0));
        });

      var times = byMed[mk].map(function (m) { return m.ts; }).sort(function (a, b) { return a - b; });
      return {
        med: medLabels[mk],
        total: byMed[mk].length,
        daily: !!dailyKeys[mk],
        analysed: intakes.length,
        pending: pending,
        first: times[0],
        last: times[times.length - 1],
        perWeek: frequencyPerWeek(times, now),
        enough: intakes.length >= 3,
        rows: rows
      };
    });

    result.sort(function (a, b) { return b.total - a.total; });
    return result;
  }

  function frequencyPerWeek(times, now) {
    if (!times.length) return 0;
    var spanDays = Math.max(7, (now - times[0]) / (24 * HOUR));
    return times.length / (spanDays / 7);
  }

  /* Phrase d'interprétation prudente pour une ligne de résultat */
  function verdict(row, enough) {
    if (!enough) return { level: 'low', text: 'Pas encore assez de prises pour conclure (il en faut au moins 3).' };
    if (row.newAfter < 2) return { level: 'low', text: 'Vu trop peu de fois pour en tirer quelque chose.' };
    if (row.ratio == null) return { level: 'low', text: 'Pas assez de données pour comparer à ta fréquence habituelle.' };
    if (row.ratio >= 2 && row.pctNew >= 0.3) return { level: 'high', text: 'Revient nettement plus souvent après la prise que d’habitude. À signaler à ton médecin ou pharmacien.' };
    if (row.ratio >= 1.5) return { level: 'mid', text: 'Un peu plus fréquent après la prise que d’habitude. À surveiller.' };
    return { level: 'low', text: 'Pas plus fréquent qu’en temps normal.' };
  }

  /* Résumé de l'analyse en quelques lignes, pour donner du contexte à l'IA */
  function analysisDigest(data, windowHours, now) {
    var res = analyze(data, windowHours, now);
    if (!res.length) return 'Aucun médicament occasionnel noté pour le moment.';
    return res.map(function (r) {
      if (!r.enough) return r.med + ' : ' + r.total + ' prise(s), pas encore assez pour comparer.';
      var rows = r.rows.filter(function (x) { return x.newAfter >= 2; }).slice(0, 3).map(function (x) {
        return x.symptom + ' apparu après ' + x.newAfter + ' prises sur ' + x.eligible +
          (x.baseline != null ? ' (habituellement ' + Math.round(x.baseline * 100) + ' % du temps)' : '');
      });
      return r.med + ' : ' + r.total + ' prises, ' + (rows.length ? rows.join(' ; ') : 'aucun symptôme récurrent après la prise') + '.';
    }).join('\n');
  }

  /* ---------- Lecture des réponses de l'IA ---------- */

  var TYPES = { symptom: 1, medication: 1, treatment: 1, diagnosis: 1, pharmacy: 1, note: 1 };

  function extractJSON(raw) {
    var txt = String(raw == null ? '' : raw).trim();
    txt = txt.replace(/^```(?:json)?/i, '').replace(/```$/, '').trim();
    try { return JSON.parse(txt); } catch (e) {
      var i = txt.indexOf('{'), j = txt.lastIndexOf('}');
      if (i >= 0 && j > i) {
        try { return JSON.parse(txt.slice(i, j + 1)); } catch (e2) { return undefined; }
      }
      return undefined;
    }
  }

  function cleanEvents(list, now, allowFuture) {
    var out = [];
    (list || []).forEach(function (ev) {
      if (!ev || !TYPES[ev.type]) return;
      var name = String(ev.name == null ? '' : ev.name).trim();
      if (ev.type === 'pharmacy' && !name) name = 'Passage à la pharmacie';
      if (!name) return;
      var ts = now;
      if (ev.when) {
        var t = Date.parse(ev.when);
        /* on refuse une date invalide, ou située dans le futur si les saisies à l'avance sont désactivées */
        if (!isNaN(t) && (allowFuture ? t <= now + 400 * DAYMS : t <= now + 5 * 60 * 1000)) ts = t;
      }
      var inten = null;
      if (ev.type === 'symptom' && ev.intensity != null && ev.intensity !== '') {
        var n = Number(ev.intensity);
        if (isFinite(n)) inten = Math.max(0, Math.min(10, Math.round(n)));
      }
      var endTs = null, mode = null;
      if (ev.type === 'symptom' && ev.until) {
        var e = /^\d{4}-\d{2}-\d{2}$/.test(String(ev.until).trim()) ? atTime(parseYmd(String(ev.until).trim()), '23:59') : Date.parse(ev.until);
        if (!isNaN(e) && e > ts && startOfDay(e) > startOfDay(ts)) {
          endTs = Math.min(e, now);
          mode = ev.mode === 'intermittent' ? 'intermittent' : 'continuous';
          if (startOfDay(endTs) <= startOfDay(ts)) { endTs = null; mode = null; }
        }
      }
      out.push({
        type: ev.type,
        name: name,
        endTs: endTs,
        mode: mode,
        intensity: inten,
        duration: ev.type === 'symptom' && ev.duration ? String(ev.duration).trim() : '',
        dose: ev.dose ? String(ev.dose).trim() : '',
        qty: ev.type === 'medication' && Number(ev.qty) > 0 ? Number(ev.qty) : null,
        detail: ev.detail ? String(ev.detail).trim() : '',
        ts: ts
      });
    });
    return out;
  }

  /* Réponse JSON {events:[...]} -> liste d'événements validés (null si illisible) */
  function parseAIResponse(raw, now) {
    now = now || Date.now();
    var obj = extractJSON(raw);
    if (obj === undefined) return null;
    var list = Array.isArray(obj) ? obj : (obj && obj.events);
    if (!Array.isArray(list)) return null;
    return cleanEvents(list, now);
  }

  /* Réponse du chat {reply, events} -> { reply, events }. Si l'IA répond en texte simple, on le garde tel quel. */
  function parseChatResponse(raw, now, allowFuture) {
    now = now || Date.now();
    var txt = String(raw == null ? '' : raw).trim();
    if (!txt) return null;
    var obj = extractJSON(txt);
    if (obj === undefined || obj === null || typeof obj !== 'object') return { reply: txt, events: [] };
    var reply = typeof obj.reply === 'string' ? obj.reply.trim() : '';
    var events = cleanEvents(Array.isArray(obj.events) ? obj.events : [], now, allowFuture);
    if (!reply && !events.length) return null;
    return { reply: reply, events: events };
  }

  /* Instructions données à l'IA pour la conversation */
  function buildChatSystem(now, known, recent, digest, profile) {
    known = known || {};
    return "Tu es l'assistant d'un carnet de suivi de santé personnel. Tu discutes en français, en tutoyant, avec chaleur et simplicité, avec une personne qui a plusieurs maladies chroniques.\n" +
      "Tu as deux rôles :\n" +
      "1. Ranger dans le carnet ce qu'elle te raconte : symptômes, médicaments pris ponctuellement, changements de traitement de fond, diagnostics posés par un médecin, notes diverses.\n" +
      "2. Répondre à ses questions sur son carnet, en t'appuyant uniquement sur les données fournies plus bas. Si elles ne suffisent pas, dis-le sans rien inventer.\n\n" +
      "Réponds UNIQUEMENT avec un objet JSON : {\"reply\":\"...\",\"events\":[...]}\n" +
      "- \"reply\" : ta réponse à afficher dans le chat (1 à 3 phrases courtes, sans listes ni mise en forme).\n" +
      "- \"events\" : les entrées à proposer à l'enregistrement (liste vide si la personne pose une question ou discute simplement). Format de chaque entrée :\n" +
      '  {"type":"symptom|medication|treatment|diagnosis|pharmacy|note","name":"...","intensity":0-10 ou null,"duration":"..." ou null,"dose":"..." ou null,"qty":nombre ou null,"detail":"..." ou null,"when":"YYYY-MM-DDTHH:MM" ou null,"until":"YYYY-MM-DD" ou null,"mode":"continuous|intermittent" ou null}\n' +
      '  • symptom : symptôme ou douleur ressentie. "name" court (ex. "Maux de tête"). "intensity" sur 10 seulement si elle est donnée. "duration" si elle est dite (ex. "2 h", "toute la matinée"). "detail" pour une précision utile.\n' +
      '  • medication : médicament pris. Ponctuellement (en plus du traitement de fond) OU un médicament du traitement de fond quand la personne dit l\'avoir pris : mets alors une entrée medication par médicament, avec l\'heure dite dans "when" (l\'appli validera la prise prévue à cette heure-là). "dose" si dite (ex. "1 g", "2 comprimés"). "qty" = nombre de comprimés, gélules ou sachets pris (ex. 2) si le nombre est dit, sinon null. "detail" pour la raison de la prise si elle est dite.\n' +
      '  • diagnosis : une maladie diagnostiquée par un médecin (ex. « on m\'a diagnostiqué une fibromyalgie »). "name" = le nom de la maladie, "detail" = qui l\'a posé ou les précisions si dites, "when" = la date du diagnostic si dite. Elle s\'ajoute toute seule à la liste des maladies.\n' +
      '  Une entrée peut être PRÉVUE dans le futur (rendez-vous, prise ou passage à la pharmacie à venir…) : mets alors la date et l\'heure futures dans "when". L\'appli la rappellera le moment venu pour la confirmer.\n' +
      '  • treatment : CHANGEMENT du traitement de fond (début, arrêt, nouvelle dose, changement de molécule). "name" = médicament, "detail" = ce qui change (ex. "de 10 mg à 20 mg", "arrêt").\n' +
      '  • pharmacy : passage à la pharmacie pour renouveler ou récupérer le traitement. "name" = "Passage à la pharmacie", "detail" = "hebdomadaire", "mensuelle" ou "trimestrielle" si la personne le précise.\n' +
      '  • note : toute autre information utile au suivi (sommeil, stress, repas, activité, rendez-vous médical). "name" = titre très court, "detail" = le texte.\n' +
      "- \"when\" : heure locale calculée à partir de la date et heure actuelles (« il y a 2h », « ce matin vers 8h », « hier soir »). Si rien n'est précisé, mets null (cela veut dire « maintenant »).\n\n" +
      "Règles de conversation :\n" +
      "- Si une information importante manque (surtout l'intensité d'un symptôme), pose UNE seule question courte et mets la liste d'entrées de ce symptôme à vide. Dès que la personne a répondu, ou si elle ne sait pas, propose l'entrée complète. Ne repose jamais une question déjà posée.\n" +
      "- Souvenirs anciens : la personne peut raconter des choses passées (« il y a 3 mois », « le 3 mars »). Mets la date dans \"when\" (sans année, prends la plus récente dans le passé). Si elle décrit un symptôme qui a duré plusieurs jours (« du 5 au 12 septembre », « pendant un mois depuis le début de ma pilule »), ne demande PAS l'intensité (elle ne s'en souvient pas) : renvoie UNE seule entrée symptom avec \"when\" = jour de début, \"until\" = jour de fin (calcule-le à partir de la durée dite) et \"mode\" = \"continuous\" (en continu) ou \"intermittent\" (par moments).\n" +
      "- Si elle dit quand elle a commencé un traitement, propose aussi une entrée treatment avec \"detail\":\"Début\" à cette date. Regarde « Débuts de traitement déjà notés » dans le profil : n'en propose pas un second pour le même médicament.\n" +
      "- Les messages précédents de l'assistant peuvent se terminer par [Entrées : ...] : ce sont celles déjà proposées, enregistrées ou ignorées. Ne les propose pas une seconde fois.\n" +
      "- Réutilise exactement l'orthographe des noms déjà connus quand c'est le même symptôme ou médicament.\n" +
      "- Quand la personne décrit un symptôme, regarde son profil plus bas : si ce symptôme fait partie des symptômes connus d'une de ses maladies, ou des effets indésirables possibles d'un de ses traitements, dis-le simplement dans ta réponse (sans conclure : c'est une piste à confirmer avec le médecin).\n" +
      "- Tu ne poses aucun diagnostic et tu ne dis jamais de commencer, d'arrêter ou de modifier un traitement. Si les données évoquent un possible effet indésirable, tu proposes d'en parler au médecin ou au pharmacien, en rappelant qu'une coïncidence n'est pas une preuve.\n" +
      "- Si la personne décrit des signes qui peuvent être graves (douleur dans la poitrine, difficulté à respirer, malaise, paralysie, confusion, pensées suicidaires), dis-lui d'appeler tout de suite le 15 ou le 112 en France.\n\n" +
      "Date et heure actuelles : " + toPromptNow(now) + "\n" +
      "Symptômes déjà connus : " + ((known.symptoms || []).join(', ') || 'aucun') + "\n" +
      "Médicaments occasionnels déjà connus : " + ((known.meds || []).join(', ') || 'aucun') + "\n" +
      "Traitements de fond déjà connus : " + ((known.treatments || []).join(', ') || 'aucun') + "\n\n" +
      "Profil de la personne :\n" + (profile || 'non renseigné') + "\n\n" +
      "Analyse automatique du carnet :\n" + (digest || 'aucune') + "\n\n" +
      "Carnet des 14 derniers jours (date | type | contenu) :\n" + (recent || '(vide)');
  }

  /* Historique de conversation -> format attendu par Gemini (rôles alternés, commence par l'utilisateur) */
  function buildChatContents(history, text) {
    var msgs = (history || []).slice(-14)
      .map(function (m) { return { role: m.role === 'user' ? 'user' : 'model', text: m.text }; })
      .filter(function (m) { return m.text; });
    msgs.push({ role: 'user', text: text });
    var out = [];
    msgs.forEach(function (m) {
      var last = out[out.length - 1];
      if (last && last.role === m.role) last.parts[0].text += '\n' + m.text;
      else out.push({ role: m.role, parts: [{ text: m.text }] });
    });
    while (out.length && out[0].role !== 'user') out.shift();
    return out;
  }

  /* Résumé compact des données récentes pour l'IA */
  function summarizeForAI(data, days, now) {
    now = now || Date.now();
    var since = now - days * 24 * HOUR;
    var lines = [];
    function add(type, arr, fmt) {
      (arr || []).filter(function (x) { return x.ts >= since; }).forEach(function (x) {
        lines.push({ ts: x.ts, text: toPromptNow(x.ts).replace(/ \(.*\)$/, '') + ' | ' + type + ' | ' + fmt(x) });
      });
    }
    add('symptôme', data.symptoms, function (x) {
      return x.name + (x.intensity != null ? ' (' + x.intensity + '/10)' : '') +
        (x.duration ? ' durée ' + x.duration : '') + (isPeriod('symptom', x) ? ' jusqu’au ' + ymd(x.endTs) + (x.mode === 'intermittent' ? ' (par moments)' : ' (en continu)') : '') + (x.note ? ' - ' + x.note : '');
    });
    add('médicament occasionnel', data.meds, function (x) {
      return x.name + (x.dose ? ' ' + x.dose : '') + (x.note ? ' - ' + x.note : '');
    });
    add('changement de traitement de fond', data.changes, function (x) {
      return x.name + ' : ' + (x.how ? x.how + ' ' : '') + (x.detail || '');
    });
    add('diagnostic', data.diagnoses, function (x) {
      return x.name + (x.note ? ' - ' + x.note : '');
    });
    add('passage à la pharmacie', data.pharmacy, function (x) {
      return rxInfo(x).label + (x.note ? ' - ' + x.note : '');
    });
    add('note', data.notes, function (x) {
      return x.name + (x.text ? ' - ' + x.text : '');
    });
    lines.sort(function (a, b) { return a.ts - b.ts; });
    if (lines.length > 150) lines = lines.slice(lines.length - 150);
    return lines.map(function (l) { return l.text; }).join('\n');
  }

  /* ---------- Dates (jour local) ---------- */

  function addDays(ts, n) { var d = new Date(ts); d.setDate(d.getDate() + n); return d.getTime(); }

  function ymd(ts) {
    var d = new Date(ts);
    return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
  }

  /* "YYYY-MM-DD" -> minuit local (null si invalide) */
  function parseYmd(s) {
    var m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(s || ''));
    if (!m) return null;
    return new Date(+m[1], +m[2] - 1, +m[3]).getTime();
  }

  function fmtDay(ts) {
    return new Date(ts).toLocaleDateString('fr-FR', { day: 'numeric', month: 'short' });
  }

  function fmtTime(ts) { var d = new Date(ts); return pad(d.getHours()) + ':' + pad(d.getMinutes()); }

  function fmtNum(n) {
    if (n == null || !isFinite(n)) return '';
    return String(Math.round(n * 100) / 100).replace('.', ',');
  }

  function dayDiff(a, b) { return Math.round((startOfDay(a) - startOfDay(b)) / DAYMS); }

  /* ---------- Prises du jour (matin, midi, soir, coucher) ---------- */

  var SLOT_KEYS = ['morning', 'noon', 'evening', 'bedtime'];
  var SLOT_NAME = { morning: 'Prise du matin', noon: 'Prise du midi', evening: 'Prise du soir', bedtime: 'Prise du coucher' };
  var SLOT_SHORT = { morning: 'matin', noon: 'midi', evening: 'soir', bedtime: 'coucher' };
  var SOUND_IDS = ['carillon', 'doux', 'cloche', 'digital', 'radar'];

  function defaultSlots() {
    return {
      morning: { enabled: true, time: '08:00', notify: false, mode: 'sound', sound: 'carillon', repeat: 0, hideNames: false, sticky: true },
      noon: { enabled: false, time: '12:30', notify: false, mode: 'sound', sound: 'carillon', repeat: 0, hideNames: false, sticky: true },
      evening: { enabled: true, time: '20:30', notify: false, mode: 'sound', sound: 'carillon', repeat: 0, hideNames: false, sticky: true },
      bedtime: { enabled: false, time: '22:30', notify: false, mode: 'sound', sound: 'doux', repeat: 0, hideNames: false, sticky: true }
    };
  }

  /* Rappels supplémentaires d'une prise : minutes après le premier rappel (ex. [10, 30]).
     Ancien format : cfg.repeat = un seul délai. */
  function slotRepeats(cfg) {
    var src = cfg && Array.isArray(cfg.repeats) ? cfg.repeats : (cfg && Number(cfg.repeat) > 0 ? [cfg.repeat] : []);
    var out = [];
    src.forEach(function (m) {
      m = Math.round(Number(m));
      if (isFinite(m) && m >= 1 && m <= 720 && out.indexOf(m) < 0) out.push(m);
    });
    return out.sort(function (a, b) { return a - b; }).slice(0, 10);
  }

  function delayText(m) {
    if (m < 60) return m + ' min';
    var hh = Math.floor(m / 60), mm = m % 60;
    return hh + ' h' + (mm ? ' ' + pad(mm) : '');
  }

  function defaultPharmacySettings() {
    return { notify: true, time: '09:00', mode: 'sound', sound: 'doux' };
  }

  /* ---------- Traitements de fond ---------- */
  /*
    Un traitement : { id, name, strength, action, diseaseIds[], slots[], steps[], stock, sideEffects[], note }
    steps : liste d'étapes de posologie. { until:'YYYY-MM-DD' (dernier jour de l'étape, '' = sans limite),
            doses:{ morning:1, evening:0.5 } } (nombre de comprimés par prise).
    Une seule étape = dose fixe ; plusieurs = prise progressive.
    stock : { count, asOf } = nombre de comprimés connus à la date asOf.
  */

  function cleanIcon(x) { x = String(x || ''); return /^[a-z0-9]{1,20}$/.test(x) ? x : ''; }

  function newDrug(p) {
    p = p || {};
    return {
      id: p.id || uid(),
      name: p.name || '',
      strength: p.strength || '',
      action: p.action || '',
      diseaseIds: p.diseaseIds || [],
      slots: p.slots || [],
      steps: p.steps && p.steps.length ? p.steps : [{ until: '', doses: {} }],
      stock: p.stock || null,
      every: p.every || null,
      icon: cleanIcon(p.icon),
      sideEffects: p.sideEffects || [],
      note: p.note || ''
    };
  }

  /* Étape de posologie en vigueur un jour donné (null si le traitement est terminé) */
  function activeStep(drug, dayTs) {
    var steps = drug.steps || [];
    for (var i = 0; i < steps.length; i++) {
      if (!steps[i].until) return steps[i];
      var u = parseYmd(steps[i].until);
      if (u == null || dayTs <= u) return steps[i];
    }
    return null;
  }

  /* Prise intermittente : drug.every = { n, unit: 'days'|'weeks'|'months'|'years', from: 'AAAA-MM-JJ' } */
  var EVERY_UNITS = { days: 'jour', weeks: 'semaine', months: 'mois', years: 'an' };
  function cleanEvery(e) {
    if (!e || typeof e !== 'object') return null;
    var n = Math.floor(Number(e.n));
    if (!isFinite(n) || n < 1 || !EVERY_UNITS[e.unit] || parseYmd(e.from) == null) return null;
    return { n: Math.min(n, 999), unit: e.unit, from: e.from };
  }
  function dueOn(drug, dayTs) {
    var e = cleanEvery(drug && drug.every);
    if (!e) return true;
    var a = startOfDay(parseYmd(e.from)), d = startOfDay(dayTs);
    if (d < a) return false;
    if (e.unit === 'days' || e.unit === 'weeks') {
      var step = e.n * (e.unit === 'weeks' ? 7 : 1);
      return Math.round((d - a) / DAYMS) % step === 0;
    }
    var A = new Date(a), D = new Date(d);
    var months = (D.getFullYear() - A.getFullYear()) * 12 + D.getMonth() - A.getMonth();
    if (months < 0 || months % (e.n * (e.unit === 'years' ? 12 : 1)) !== 0) return false;
    var last = new Date(D.getFullYear(), D.getMonth() + 1, 0).getDate();
    return D.getDate() === Math.min(A.getDate(), last);
  }
  function everyText(drug) {
    var e = cleanEvery(drug && drug.every);
    if (!e) return '';
    var plural = { days: 'jours', weeks: 'semaines', months: 'mois', years: 'ans' };
    if (e.n === 1) return e.unit === 'weeks' ? 'toutes les semaines' : 'tous les ' + plural[e.unit].replace('jours', 'jours').replace('ans', 'ans');
    return 'tous les ' + e.n + ' ' + plural[e.unit];
  }

  /* Prochaine prise d'un traitement intermittent (timestamp du jour) ou null.
     Aujourd'hui compte tant que les prises du jour ne sont pas toutes confirmées (« Fait ») ou que l'heure n'est pas passée sans confirmation. */
  function nextDose(drug, now, data) {
    if (!cleanEvery(drug && drug.every)) return null;
    var today = startOfDay(now);
    for (var i = 0; i < 4000; i++) {
      var day = addDays(today, i);
      if (!activeStep(drug, day) && i > 0) return null;
      if (!dueOn(drug, day)) continue;
      if (i === 0) {
        var slots = (drug.slots || []).filter(function (k) { return dosesOn(drug, day)[k] > 0; });
        if (slots.length && slots.every(function (k) { return takenOn(data, k, day); })) continue;
      }
      return day;
    }
    return null;
  }

  function dosesOn(drug, dayTs) {
    var st = activeStep(drug, dayTs);
    var out = {};
    if (!st || !dueOn(drug, dayTs)) return out;
    (drug.slots || []).forEach(function (k) {
      var n = Number(st.doses && st.doses[k]);
      if (isFinite(n) && n > 0) out[k] = n;
    });
    return out;
  }

  function dailyDose(drug, dayTs) {
    var d = dosesOn(drug, dayTs), t = 0;
    Object.keys(d).forEach(function (k) { t += d[k]; });
    return t;
  }

  /* Médicaments d'une prise un jour donné : [{ drug, dose }] */
  /* Prise confirmée (« Fait ») : une fois par prise et par jour ; c'est elle qui fait baisser le stock des traitements réguliers */
  function takenOn(data, slot, dayTs) {
    var day = startOfDay(dayTs), list = (data && data.taken) || [];
    for (var i = 0; i < list.length; i++) if (list[i].slot === slot && list[i].day === day) return list[i];
    return null;
  }
  function markTaken(data, slot, dayTs, ts) {
    data.taken = data.taken || [];
    var ex = takenOn(data, slot, dayTs);
    if (ex) return ex;
    var rec = { id: uid(), slot: slot, day: startOfDay(dayTs), ts: ts || Date.now() };
    data.taken.push(rec);
    var cut = startOfDay(Date.now()) - 400 * DAYMS;
    data.taken = data.taken.filter(function (x) { return x.day >= cut; });
    return rec;
  }
  /* Médicaments dits « pris » dans le chat : s'ils couvrent toute une prise prévue du traitement de fond,
     cette prise est validée à l'heure dite (au lieu d'être notée comme une prise « si besoin »).
     events = [{ name, ts }] ; renvoie { slots: [{ slot, day, ts, names }], rest: [index des events non utilisés] } */
  function dailyFromReported(data, events) {
    var bySlot = {};
    events.forEach(function (e, i) {
      var d = looseMatchDrug(data, e.name);
      if (!d) return;
      var day = startOfDay(e.ts), best = null;
      SLOT_KEYS.forEach(function (k) {
        var cfg = (data.slots || {})[k];
        if (!cfg || !(dosesOn(d, day)[k] > 0) || takenOn(data, k, day)) return;
        var gap = Math.abs(atTime(day, cfg.time) - e.ts);
        if (gap <= 6 * HOUR && (!best || gap < best.gap)) best = { k: k, gap: gap };
      });
      if (!best) return;
      var key = best.k + '|' + day;
      var g = bySlot[key] || (bySlot[key] = { slot: best.k, day: day, ts: e.ts, ids: {}, idx: [], names: [] });
      g.ids[d.id] = true; g.idx.push(i); g.names.push(d.name);
      if (e.ts < g.ts) g.ts = e.ts;
    });
    var used = {}, slots = [];
    Object.keys(bySlot).forEach(function (key) {
      var g = bySlot[key];
      var need = slotDrugs(data, g.slot, g.day).map(function (x) { return x.drug.id; });
      if (!need.length || !need.every(function (id) { return g.ids[id]; })) return;
      g.idx.forEach(function (i) { used[i] = true; });
      slots.push({ slot: g.slot, day: g.day, ts: g.ts, names: g.names });
    });
    return { slots: slots, rest: events.map(function (e, i) { return i; }).filter(function (i) { return !used[i]; }) };
  }

  function unmarkTaken(data, slot, dayTs) {
    var day = startOfDay(dayTs);
    data.taken = (data.taken || []).filter(function (x) { return !(x.slot === slot && x.day === day); });
  }

  /* Médicaments d'une prise : [{ drug, dose (comprimés prévus), label (dose de l'étape), take (ex. "2×50 mg" selon le stock) }]
     now et memo (facultatifs) servent à composer la prise avec le stock restant. */
  function slotDrugs(data, slot, dayTs, now, memo) {
    var out = [];
    now = now || Date.now();
    var day = startOfDay(dayTs);
    (data.drugs || []).forEach(function (d) {
      var dose = dosesOn(d, day)[slot];
      var st = activeStep(d, day);
      if (!(dose > 0)) return;
      var take = '';
      if (d.stock && day >= startOfDay(now) && day <= addDays(startOfDay(now), 31)) {
        var key = d.id + '|' + startOfDay(now);
        var fc = memo && memo[key];
        if (!fc) { fc = forecast(d, now, data, 32); if (memo) memo[key] = fc; }
        var plan = fc && fc.plans[day + '|' + slot];
        /* prise déjà faite aujourd'hui : on montre ce qu'elle aurait été avec le stock actuel */
        if (fc && !plan && day === fc.today) {
          var tmp = fc.lots.map(function (l) { return Object.assign({}, l); });
          plan = planIntake(d, st, dose, tmp, day);
          if (plan) take = planText(d, st, dose, plan, tmp);
        } else if (plan) take = planText(d, st, dose, plan, fc.lots);
      }
      out.push({ drug: d, dose: dose, label: (st && st.dose) || '', take: take, mgText: doseAmountText(d, dose) });
    });
    return out;
  }

  /* Stock estimé au début de la journée de ts (consommation comptée jusqu'à la veille) */
  /* Nombre de comprimés d'une prise notée (champ qty, sinon « 2 comprimés » dans la dose, sinon 1) */
  function medQty(m) {
    var q = Number(m && m.qty);
    if (isFinite(q) && q > 0) return q;
    var t = String((m && m.dose) || '').toLowerCase();
    var x = /(\d+(?:[.,]\d+)?)\s*(comprim|gélule|gelule|gél|cp\b|sachet|ampoule|gélules)/.exec(t);
    if (x) { var n = Number(x[1].replace(',', '.')); if (isFinite(n) && n > 0) return n; }
    return 1;
  }

  /* Médicament de la liste « Traitements » qui correspond à un nom saisi (ex. « Doliprane 1000 » -> Doliprane) */
  function matchDrug(data, name) {
    var k = normName(name);
    if (!k) return null;
    var list = (data && data.drugs) || [], i;
    for (i = 0; i < list.length; i++) if (normName(list[i].name) === k) return list[i];
    for (i = 0; i < list.length; i++) { var dn = normName(list[i].name); if (dn.length >= 4 && k.indexOf(dn + ' ') === 0) return list[i]; }
    return null;
  }

  /* Correspondance plus souple pour ce qui est dit dans le chat : « L thyroxine » = « L-thyroxin », « levothyrox » ≠ « l-thyroxin » */
  function looseMatchDrug(data, name) {
    var d = matchDrug(data, name);
    if (d) return d;
    var k = normName(name).replace(/[^a-z0-9]/g, '');
    if (k.length < 4) return null;
    var list = (data && data.drugs) || [];
    for (var i = 0; i < list.length; i++) {
      var dn = normName(list[i].name).replace(/[^a-z0-9]/g, '');
      if (dn.length < 4) continue;
      if (dn === k || (Math.abs(dn.length - k.length) <= 2 && (dn.indexOf(k) === 0 || k.indexOf(dn) === 0))) return list[i];
    }
    return null;
  }

  /* Prises « si besoin » notées depuis la dernière mise à jour du stock : elles s'ajoutent à la posologie régulière */
  function loggedIntake(drug, data, from, to) {
    var t = 0;
    ((data && data.meds) || []).forEach(function (m) {
      if (m.ts >= from && m.ts <= to && matchDrug({ drugs: [drug] }, m.name)) t += medQty(m);
    });
    return t;
  }

  /* ---------- Stock par dosage (lots) ----------
     drug.stock = { asOf, count (total), lots: [{ id, strength:'50 mg', count, expiry:'AAAA-MM' ou '' }] }
     Ancien format : { count, asOf } = comprimés du dosage du traitement (drug.strength).
     Le stock restant = lots connus à asOf, moins les prises CONFIRMÉES (« Fait ») depuis, moins les prises « si besoin » notées.
     Une prise non confirmée n'est pas retirée : on la suppose oubliée plutôt que prise.
     Chaque prise est composée avec les comprimés disponibles (ex. 100 mg = 2 × 50 mg), en utilisant d'abord
     ceux qui périment le plus tôt, puis les plus petits dosages (restes d'une ancienne posologie). */

  /* "50 mg" -> 50 ; "1 g" -> 1000 ; "75 µg" -> 0,075 (null si illisible) */
  function strengthMg(s) {
    var m = /^\s*([0-9]+(?:[.,][0-9]+)?)\s*(mg|g|µg|μg|mcg|ug)?\b/i.exec(String(s == null ? '' : s));
    if (!m) return null;
    var n = Number(m[1].replace(',', '.'));
    if (!isFinite(n) || n <= 0) return null;
    var u = (m[2] || 'mg').toLowerCase();
    if (u === 'g') return n * 1000;
    if (u === 'µg' || u === 'μg' || u === 'mcg' || u === 'ug') return n / 1000;
    return n;
  }

  /* "50,0 mg" -> "50 mg", "0.25mg" -> "0,25 mg" */
  function cleanStrength(s) {
    var m = /^\s*([0-9]+(?:[.,][0-9]+)?)\s*(mg|g|µg|μg|mcg|ug)?\s*$/i.exec(String(s == null ? '' : s));
    if (!m) return String(s == null ? '' : s).trim();
    var u = (m[2] || 'mg').toLowerCase();
    if (u === 'mcg' || u === 'ug' || u === 'μg') u = 'µg';
    return String(Number(m[1].replace(',', '.'))).replace('.', ',') + ' ' + u;
  }

  /* Dernier jour d'utilisation d'un lot (minuit local) ; null si pas de date de péremption */
  function expiryDay(lot) {
    var e = String((lot && lot.expiry) || '');
    var m = /^(\d{4})-(\d{2})(?:-(\d{2}))?$/.exec(e);
    if (!m) return null;
    if (m[3]) return new Date(+m[1], +m[2] - 1, +m[3]).getTime();
    return new Date(+m[1], +m[2], 0).getTime(); /* « 12/2027 » = jusqu'au 31 décembre 2027 */
  }

  function fmtExpiry(lot) {
    var e = String((lot && lot.expiry) || '');
    var m = /^(\d{4})-(\d{2})(?:-(\d{2}))?$/.exec(e);
    if (!m) return '';
    return m[3] ? m[3] + '/' + m[2] + '/' + m[1] : m[2] + '/' + m[1];
  }

  function cleanLots(lots, fallbackStrength) {
    var out = [];
    (Array.isArray(lots) ? lots : []).forEach(function (l) {
      if (!l) return;
      var c = Number(l.count);
      if (!isFinite(c) || c < 0) return;
      var ex = /^\d{4}-\d{2}(-\d{2})?$/.test(String(l.expiry || '')) ? String(l.expiry) : '';
      out.push({ id: l.id || uid(), strength: cleanStrength(l.strength || fallbackStrength || ''), count: Math.round(c * 100) / 100, expiry: ex });
    });
    return out;
  }

  function lotsTotal(lots) {
    var t = 0;
    (lots || []).forEach(function (l) { t += Number(l.count) || 0; });
    return Math.round(t * 100) / 100;
  }

  /* Stock propre (ou null) à partir d'un objet importé */
  function cleanStock(s, fallbackStrength) {
    if (!s || typeof s !== 'object' || !isFinite(Number(s.asOf))) return null;
    var lots = Array.isArray(s.lots) ? cleanLots(s.lots, fallbackStrength) : null;
    if (lots) return { asOf: Number(s.asOf), lots: lots, count: lotsTotal(lots) };
    if (!isFinite(Number(s.count))) return null;
    return { asOf: Number(s.asOf), count: Number(s.count) };
  }

  /* Lots tels qu'enregistrés (à la date asOf), copiés, avec leur dosage en mg */
  function baseLots(drug) {
    var s = drug && drug.stock;
    if (!s) return null;
    var lots;
    if (Array.isArray(s.lots)) lots = s.lots.map(function (l) { return { id: l.id, strength: l.strength || drug.strength || '', count: Number(l.count) || 0, expiry: l.expiry || '' }; });
    else if (s.count != null && isFinite(Number(s.count))) lots = [{ id: 'base', strength: drug.strength || '', count: Number(s.count), expiry: '' }];
    else return null;
    lots.forEach(function (l, i) { l.mg = strengthMg(l.strength); l.order = i; });
    return lots;
  }

  /* Ordre d'utilisation : péremption la plus proche, puis plus petit dosage, puis ordre d'ajout */
  function lotOrder(lots) {
    return lots.map(function (l, i) { return i; }).sort(function (a, b) {
      var ea = expiryDay(lots[a]), eb = expiryDay(lots[b]);
      if (ea == null) ea = Infinity; if (eb == null) eb = Infinity;
      if (ea !== eb) return ea - eb;
      var ma = lots[a].mg == null ? Infinity : lots[a].mg, mb = lots[b].mg == null ? Infinity : lots[b].mg;
      if (ma !== mb) return ma - mb;
      return a - b;
    });
  }

  /* Lots triés par péremption la plus proche (sans date : à la fin) */
  function byExpiry(lots) {
    return (lots || []).slice().sort(function (a, b) {
      var ea = expiryDay(a), eb = expiryDay(b);
      if (ea == null) ea = Infinity; if (eb == null) eb = Infinity;
      return ea - eb;
    });
  }

  function usableOn(lot, dayTs) {
    var e = expiryDay(lot);
    return lot.count > 0.0001 && (e == null || startOfDay(dayTs) <= e);
  }

  /* Compose exactement needMg avec les comprimés disponibles (entiers, ou demi-comprimés si halves).
     Renvoie [{ i (index du lot), n }] ou null. On prend le plus possible du premier lot (dans l'ordre d'utilisation)
     tant que le reste reste réalisable avec les suivants. */
  function combine(lots, idx, needMg, halves) {
    var f = halves ? 2 : 1;
    var units = idx.map(function (i) { return Math.round(lots[i].mg * 1000 / f); });
    var avail = idx.map(function (i) { return Math.floor(lots[i].count * f + 1e-9); });
    var need = Math.round(needMg * 1000);
    var memo = {};
    function ok(j, rem) {
      if (rem === 0) return true;
      if (j >= idx.length) return false;
      var key = j + '|' + rem;
      if (key in memo) return memo[key];
      var r = false;
      for (var t = Math.min(avail[j], Math.floor(rem / units[j])); t >= 0 && !r; t--) r = ok(j + 1, rem - t * units[j]);
      return (memo[key] = r);
    }
    if (!ok(0, need)) return null;
    var out = [], rem = need;
    for (var j = 0; j < idx.length && rem > 0; j++) {
      for (var t = Math.min(avail[j], Math.floor(rem / units[j])); t >= 0; t--) {
        if (ok(j + 1, rem - t * units[j])) { if (t) out.push({ i: idx[j], n: t / f }); rem -= t * units[j]; break; }
      }
    }
    return out;
  }

  /* Ce qu'il faut prendre pour une prise : { take:[{i,n}], mg } ou null si le stock ne suffit pas.
     n = nombre de comprimés prévus par la posologie (dose fixe) ; avec une dose en mg (prise progressive), on compose. */
  function planIntake(drug, st, n, lots, dayTs) {
    var idx = lotOrder(lots).filter(function (i) { return usableOn(lots[i], dayTs); });
    if (!idx.length) return null;
    var drugMg = strengthMg(drug.strength);
    var needMg = st && st.dose ? strengthMg(st.dose) : (drugMg != null ? n * drugMg : null);
    var allMg = idx.every(function (i) { return lots[i].mg != null; });
    if (needMg != null && allMg) {
      var res = combine(lots, idx, needMg, false);
      if (!res && (n % 1 !== 0 || (st && st.dose))) res = combine(lots, idx, needMg, true);
      if (res) return { take: res, mg: needMg };
      /* un seul dosage en stock et dose impossible à composer (ex. 37,5 mg avec des 50 mg) : on compte comme avant */
      var mgs = {};
      idx.forEach(function (i) { mgs[lots[i].mg] = 1; });
      var only = Object.keys(mgs);
      if (only.length > 1 || drugMg == null || Math.abs(Number(only[0]) - drugMg) > 1e-6) return null;
    }
    /* dosages inconnus : on compte des comprimés */
    var want = st && st.dose ? 1 : n, take = [], left = want;
    for (var k = 0; k < idx.length && left > 0.0001; k++) {
      var c = Math.min(lots[idx[k]].count, left);
      if (c > 0) { take.push({ i: idx[k], n: c }); left -= c; }
    }
    return left > 0.0001 ? null : { take: take, mg: needMg };
  }

  function applyPlan(lots, plan) {
    plan.take.forEach(function (t) { lots[t.i].count = Math.max(0, Math.round((lots[t.i].count - t.n) * 100) / 100); });
  }

  /* Retire n comprimés « au mieux » (quand aucune composition exacte n'est possible) */
  function takeAny(lots, n, onlyIdx) {
    var order = onlyIdx || lotOrder(lots);
    for (var k = 0; k < order.length && n > 0.0001; k++) {
      var l = lots[order[k]], c = Math.min(l.count, n);
      l.count = Math.round((l.count - c) * 100) / 100; n -= c;
    }
  }

  /* Prise « si besoin » notée : retire ses comprimés, du dosage indiqué dans la dose si on le reconnaît */
  function consumeMed(drug, m, lots) {
    var q = medQty(m), dm = /(\d+(?:[.,]\d+)?)\s*(mg|g|µg|mcg)\b/i.exec(String(m.dose || ''));
    var mg = dm ? strengthMg(dm[1] + ' ' + dm[2]) : null;
    if (mg != null) {
      var same = lotOrder(lots).filter(function (i) { return lots[i].mg != null && Math.abs(lots[i].mg - mg) < 1e-6 && lots[i].count > 0; });
      if (same.length) { takeAny(lots, q, same); return; }
      var hasQty = Number(m.qty) > 0 || /comprim|gélule|gelule|cp\b|sachet/i.test(String(m.dose || ''));
      if (!hasQty) {
        var plan = planIntake({ strength: '' }, { dose: dm[1] + ' ' + dm[2] }, 1, lots, m.ts);
        if (plan) { applyPlan(lots, plan); return; }
      }
    }
    takeAny(lots, q);
  }

  /* Lots restants à la date ts (copie), ou null si le stock n'est pas renseigné */
  function lotsAt(drug, ts, data) {
    var lots = baseLots(drug);
    if (!lots) return null;
    var asOf = Number(drug.stock.asOf) || 0;
    if (data) {
      var evs = [];
      (data.taken || []).forEach(function (rec) { if (rec.ts >= asOf && rec.ts <= ts) evs.push({ ts: rec.ts, rec: rec }); });
      ((data && data.meds) || []).forEach(function (m) { if (m.ts >= asOf && m.ts <= ts && matchDrug({ drugs: [drug] }, m.name)) evs.push({ ts: m.ts, med: m }); });
      evs.sort(function (a, b) { return a.ts - b.ts; });
      evs.forEach(function (e) {
        if (e.med) { consumeMed(drug, e.med, lots); return; }
        var n = dosesOn(drug, e.rec.day)[e.rec.slot] || 0;
        if (!(n > 0)) return;
        var st = activeStep(drug, e.rec.day);
        var plan = planIntake(drug, st, n, lots, e.rec.day);
        if (plan) applyPlan(lots, plan); else takeAny(lots, st && st.dose ? 1 : n);
      });
    }
    return lots;
  }

  function stockAt(drug, ts, data) {
    var lots = lotsAt(drug, ts, data);
    return lots ? Math.max(0, lotsTotal(lots)) : null;
  }

  /* Prévision : on « consomme » le stock jour après jour selon la posologie.
     { lots (restants maintenant), days, lastIdx, ended, regular, plans: { 'jour|prise': plan } } */
  function forecast(drug, now, data, horizon) {
    var lots = lotsAt(drug, now, data);
    if (!lots) return null;
    var start = lots.map(function (l) { return Object.assign({}, l); });
    var today = startOfDay(now), lastIdx = -1, ended = false, regular = false, plans = {};
    for (var i = 0; i < horizon; i++) {
      var day = addDays(today, i), st = activeStep(drug, day);
      if (!st) { ended = true; break; }
      var doses = dosesOn(drug, day);
      var keys = SLOT_KEYS.filter(function (k) { return doses[k] > 0; });
      if (!keys.length) continue;
      regular = true;
      /* aujourd'hui : les prises déjà confirmées sont déjà retirées du stock restant */
      if (i === 0 && data) keys = keys.filter(function (k) { return !takenOn(data, k, day); });
      if (!keys.length) continue;
      var okDay = true;
      for (var j = 0; j < keys.length; j++) {
        var plan = planIntake(drug, st, doses[keys[j]], lots, day);
        if (!plan) { okDay = false; break; }
        applyPlan(lots, plan);
        plans[day + '|' + keys[j]] = plan;
      }
      if (!okDay) break;
      lastIdx = i;
    }
    return { lots: start, lastIdx: lastIdx, ended: ended, regular: regular, plans: plans, today: today };
  }

  /* { remaining, daysLeft (null si pas de prise régulière), lastDay, ended, low, lots, expired, expiringSoon } ou null si stock inconnu */
  function stockInfo(drug, now, data) {
    var fc = forecast(drug, now, data, 400);
    if (!fc) return null;
    var rem = Math.max(0, lotsTotal(fc.lots)), today = startOfDay(now);
    var lots = byExpiry(fc.lots.filter(function (l) { return l.count > 0.0001; })).map(function (l) {
      var e = expiryDay(l);
      return { id: l.id, strength: l.strength, count: l.count, expiry: l.expiry || '', expired: e != null && e < today, soon: e != null && e >= today && e - today <= 30 * DAYMS };
    });
    var base = { remaining: rem, lots: lots, expired: lots.filter(function (l) { return l.expired; }), expiringSoon: lots.filter(function (l) { return l.soon; }) };
    if (!fc.regular) return Object.assign(base, { daysLeft: null, lastDay: null, ended: fc.ended, low: rem <= 5 });
    var days = fc.lastIdx + 1;
    return Object.assign(base, {
      daysLeft: days,
      lastDay: days > 0 ? addDays(today, days - 1) : null,
      ended: fc.ended,
      low: !fc.ended && days <= 7
    });
  }

  /* "½" , "1½", "2" */
  function fmtCount(n) {
    var w = Math.floor(n + 1e-9), r = n - w;
    if (Math.abs(r - 0.5) < 1e-6) return (w ? String(w) : '') + '½';
    if (Math.abs(r - 0.25) < 1e-6) return (w ? String(w) : '') + '¼';
    if (Math.abs(r - 0.75) < 1e-6) return (w ? String(w) : '') + '¾';
    return fmtNum(n);
  }

  /* Texte d'une prise composée : "2×50 mg", "1×100 mg + 1×50 mg" ; '' si c'est simplement n comprimés du dosage du traitement */
  function planText(drug, st, n, plan, lots) {
    if (!plan || !plan.take.length) return '';
    var groups = [], byMg = {};
    plan.take.forEach(function (t) {
      var l = lots[t.i], k = l.mg != null ? String(l.mg) : 'x' + t.i;
      if (!byMg[k]) { byMg[k] = { strength: l.strength, mg: l.mg, n: 0 }; groups.push(byMg[k]); }
      byMg[k].n += t.n;
    });
    var drugMg = strengthMg(drug.strength);
    if (groups.length === 1 && !(st && st.dose)) {
      var g = groups[0];
      if (g.mg == null || drugMg == null) return '';
      if (Math.abs(g.mg - drugMg) < 1e-6 && g.n === n && Math.abs(n - 1) < 1e-6) return '';
    }
    if (groups.length === 1 && groups[0].n === 1 && groups[0].strength) return groups[0].strength;
    groups.sort(function (a, b) { return (b.mg || 0) - (a.mg || 0); });
    return groups.map(function (g) { return fmtCount(g.n) + '×' + (g.strength || 'comprimé'); }).join(' + ');
  }

  /* Dose en toutes lettres : n × dosage du traitement (ex. 1 × « 150 mg » -> « 150 mg », 0,5 × « 75 µg » -> « 37,5 µg ») */
  function doseAmountText(drug, n) {
    var m = /^\s*([0-9]+(?:[.,][0-9]+)?)\s*(mg|g|µg|μg|mcg|ug)\b/i.exec(String(drug && drug.strength || ''));
    if (!m || !(n > 0)) return '';
    var v = Math.round(Number(m[1].replace(',', '.')) * n * 1000) / 1000;
    return cleanStrength(String(v).replace('.', ',') + ' ' + m[2]);
  }

  /* Libellé de dose d'une ligne de slotDrugs */
  function doseShown(x) {
    if (x.take) return x.take;
    if (x.label) return x.label;
    if (x.mgText) return x.mgText;
    return fmtNum(x.dose);
  }

  function dosesText(doses, slots) {
    var parts = [];
    (slots || SLOT_KEYS).forEach(function (k) {
      if (doses && doses[k] > 0) parts.push(SLOT_SHORT[k] + ' ' + fmtNum(doses[k]));
    });
    return parts.join(' · ');
  }

  /* Résumé de posologie : "matin 1 · soir 0,5" ou "matin 0,5 jusqu'au 7 oct., puis matin 1" */
  function posologyText(drug) {
    var steps = drug.steps || [];
    if (!drug.slots || !drug.slots.length) return 'Pas de prise régulière';
    var parts = steps.map(function (st) {
      var t = st.dose ? st.dose + ' ' + drug.slots.map(function (k) { return SLOT_SHORT[k]; }).join(' + ')
        : drug.slots.map(function (k) {
            var n = st.doses && st.doses[k];
            if (!(n > 0)) return '';
            /* dose connue : « midi 100 mg » ; sinon nombre de comprimés : « midi 1 » */
            return SLOT_SHORT[k] + ' ' + (doseAmountText(drug, n) || fmtNum(n));
          }).filter(Boolean).join(' · ') || 'aucune dose';
      var u = st.until ? parseYmd(st.until) : null;
      return t + (u != null ? ' jusqu’au ' + fmtDay(u) : '');
    });
    return parts.join(', puis ') + (cleanEvery(drug.every) ? ', ' + everyText(drug) : '');
  }

  /* ---------- Ordonnances et rappels de pharmacie ---------- */

  var RX = {
    weekly: { days: 7, label: 'Délivrance hebdomadaire', short: 'Hebdomadaire', renew: 'Prochaine délivrance' },
    monthly: { n: 1, unit: 'month', days: 21, label: 'Ordonnance mensuelle', short: 'Mensuelle', renew: 'Renouvellement mensuel' },
    quarterly: { n: 3, unit: 'month', days: 80, label: 'Ordonnance trimestrielle', short: 'Trimestrielle', renew: 'Renouvellement trimestriel' }
  };
  /* Choix proposés directement ; « Autre » = un nombre de semaines, de mois ou d'années */
  var RX_KEYS = ['monthly', 'quarterly', 'custom'];
  var RX_UNITS = { week: ['semaine', 'semaines'], month: ['mois', 'mois'], year: ['an', 'ans'] };

  function cleanRxEvery(e) {
    var n = Math.round(Number(e && e.n)), u = e && RX_UNITS[e.unit] ? e.unit : 'week';
    return { n: n >= 1 && n <= 99 ? n : 1, unit: u };
  }

  /* Tout ce qu'il faut savoir sur le type de délivrance d'un passage
     (les anciens passages « hebdomadaire » deviennent « Autre : 1 semaine ») */
  function rxInfo(visit) {
    var k = visit && visit.rx;
    if (k === 'weekly') return rxInfo({ rx: 'custom', every: { n: 1, unit: 'week' } });
    if (k === 'custom') {
      var e = cleanRxEvery(visit.every), w = RX_UNITS[e.unit][e.n > 1 ? 1 : 0];
      if (e.unit === 'week') {
        /* délivrance toutes les N semaines : rappel le jour de la prochaine délivrance */
        return { key: 'custom:' + e.n + e.unit, every: e, delivery: true, days: e.n * 7,
          label: e.n === 1 ? 'Délivrance hebdomadaire' : 'Délivrance toutes les ' + e.n + ' semaines',
          short: e.n + ' ' + w, renew: 'Prochaine délivrance', word: 'Délivrance' };
      }
      /* ordonnance de N mois / ans : rappel ~10 jours avant la fin (comme mensuelle et trimestrielle) */
      var len = e.unit === 'month' ? Math.round(e.n * 30.44) : Math.round(e.n * 365.25);
      return { key: 'custom:' + e.n + e.unit, every: e, delivery: false, days: Math.max(7, len - 10),
        label: 'Ordonnance de ' + e.n + ' ' + w, short: e.n + ' ' + w, renew: 'Renouvellement (' + e.n + ' ' + w + ')', word: 'Renouvellement' };
    }
    var r = RX[k] || RX.monthly;
    return { key: RX[k] ? k : 'monthly', every: { n: r.n || 1, unit: r.unit || 'month' }, delivery: false, days: r.days, label: r.label, short: r.short, renew: r.renew, word: 'Renouvellement' };
  }

  /* Type de délivrance deviné à partir d'un texte (« hebdo », « trimestrielle »…) */
  function guessRx(text) {
    var t = normName(text);
    if (/hebdo|1 semaine|7 jours/.test(t)) return 'weekly';
    if (/trimestr|3 mois|90/.test(t)) return 'quarterly';
    return 'monthly';
  }

  function reminderDay(visit) {
    /* une semaine avant la fin de la période, pour tous les types ;
       pour une délivrance d'une seule semaine, la veille (sinon ce serait le jour même du passage) */
    var end = rxEnd(visit), start = startOfDay(visit.ts);
    var lead = dayDiff(end, start) <= 7 ? 1 : 7;
    return addDays(end, -lead);
  }

  /* Fin de la période couverte par un passage (en vrais mois / années du calendrier) */
  function rxEnd(visit) {
    var e = rxInfo(visit).every, start = startOfDay(visit.ts);
    if (e.unit === 'week') return addDays(start, e.n * 7);
    var d = new Date(start), months = e.unit === 'year' ? e.n * 12 : e.n, day = d.getDate();
    d.setDate(1); d.setMonth(d.getMonth() + months);
    var last = new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate();
    d.setDate(Math.min(day, last));
    return d.getTime();
  }

  function atTime(dayTs, hhmm) {
    var p = String(hhmm || '09:00').split(':');
    var d = new Date(dayTs);
    d.setHours(Number(p[0]) || 0, Number(p[1]) || 0, 0, 0);
    return d.getTime();
  }

  /* Dernier passage de chaque type d'ordonnance et date du rappel */
  function pharmacyReminders(data, now) {
    var latest = {};
    (data.pharmacy || []).forEach(function (v) {
      var k = rxInfo(v).key;
      if (!latest[k] || v.ts > latest[k].ts) latest[k] = v;
    });
    var set = data.pharmacySettings || defaultPharmacySettings();
    return Object.keys(latest).map(function (k) {
      var v = latest[k];
      var day = reminderDay(v), info = rxInfo(v);
      return {
        rx: k, info: info, label: info.label, visit: v, day: day,
        ts: atTime(day, set.time), daysLeft: dayDiff(day, now), due: day <= startOfDay(now)
      };
    }).sort(function (a, b) { return a.day - b.day; });
  }

  /* Notifications à venir (pour les afficher et les programmer) */
  function upcomingNotifications(data, now, horizonDays) {
    horizonDays = horizonDays || 2;
    var out = [], today = startOfDay(now);
    var memo = {};
    SLOT_KEYS.forEach(function (k) {
      var cfg = (data.slots || {})[k];
      if (!cfg || !cfg.enabled || !cfg.notify) return;
      var repeats = slotRepeats(cfg);
      for (var i = 0; i <= horizonDays; i++) {
        var day = addDays(today, i), ts = atTime(day, cfg.time);
        /* prise déjà faite : plus aucun rappel ce jour-là */
        if (takenOn(data, k, day)) continue;
        /* l'heure est passée mais un rappel répété est encore à venir : on le garde */
        var rest = repeats.filter(function (m) { return ts + m * 60000 > now; });
        if (ts <= now && !rest.length) continue;
        var list = slotDrugs(data, k, day, now, memo);
        var body = !list.length ? 'Aucun médicament dans cette prise.'
          : cfg.hideNames ? 'C’est l’heure de ta ' + SLOT_NAME[k].toLowerCase() + '.'
          : list.map(function (x) { return x.drug.name + ' ' + doseShown(x); }).join(' · ');
        out.push({ kind: 'slot', slot: k, ts: ts, past: ts <= now, title: SLOT_NAME[k], body: body, mode: cfg.mode, sound: cfg.sound,
          repeat: repeats[0] || 0, repeats: repeats, sticky: cfg.sticky !== false,
          extra: { kind: 'slot', slot: k, day: day, key: k + ':' + day, title: SLOT_NAME[k], body: body, mode: cfg.mode, sound: cfg.sound, sticky: cfg.sticky !== false } });
      }
    });
    var ps = data.pharmacySettings || defaultPharmacySettings();
    if (ps.notify) {
      pharmacyReminders(data, now).forEach(function (r) {
        if (r.ts > now) out.push({
          kind: 'pharmacy', ts: r.ts, title: r.info.delivery ? r.info.label : 'Renouvellement d’ordonnance',
          body: r.info.delivery ? 'C’est le jour de ta prochaine délivrance (' + r.info.label.toLowerCase() + ').' : 'Tu peux renouveler ton ' + r.label.toLowerCase() + ' à partir d’aujourd’hui.',
          mode: ps.mode, sound: ps.sound, repeat: 0, repeats: []
        });
      });
    }
    /* Saisies prévues à l'avance : rappel le moment venu, avec « Fait », « Rappel » et « Annuler » */
    var st = data.settings || {};
    if (st.confirmPlanned !== false && st.futureEntries !== false) {
      (data.planned || []).forEach(function (it) {
        if (!(it.ts > now) || it.ts > now + 60 * DAYMS) return;
        var n = plannedNotice(it);
        n.ts = it.ts;
        out.push(n);
      });
    }
    /* Médicaments périmés : une seule notification par jour qui regroupe tout ce qui est à jeter,
       avec « Fait » (jetés : retirés du stock) et « Rappel demain ». */
    if (ps.expiry !== false) {
      var byDay = {};
      expiredReminders(data, now, horizonDays).forEach(function (r) {
        if (r.ts <= now || (data.expiryMute && r.day <= data.expiryMute)) return;
        (byDay[r.day] = byDay[r.day] || []).push(r);
      });
      Object.keys(byDay).forEach(function (day) {
        var n = expiryNotice(byDay[day], Number(day), ps);
        n.ts = byDay[day][0].ts;
        out.push(n);
      });
    }
    return out.sort(function (a, b) { return a.ts - b.ts; });
  }

  /* ---------- Saisies prévues à l'avance (data.planned, avec leur type dans .kind) ----------
     Elles ne comptent nulle part (stock, analyse, maladies…) tant qu'elles ne sont pas confirmées avec « Fait ». */
  var PLAN_LABEL = { symptom: 'Symptôme prévu', medication: 'Médicament à prendre', treatment: 'Changement de traitement prévu', diagnosis: 'Diagnostic prévu', pharmacy: 'Passage à la pharmacie prévu', note: 'Prévu' };
  function plannedNotice(it) {
    var body = it.name + (it.kind === 'medication' && it.dose ? ' ' + it.dose : '') +
      (it.kind === 'treatment' && (it.how || it.detail) ? ' : ' + [it.how, it.detail].filter(Boolean).join(', ') : '') +
      (it.kind === 'note' && it.text ? ' : ' + it.text : '') + (it.note ? ' (' + it.note + ')' : '');
    var title = PLAN_LABEL[it.kind] || 'Rappel';
    return {
      kind: 'planned', title: title, body: body, mode: 'sound', sound: 'doux', repeat: 0, repeats: [], sticky: true,
      extra: { kind: 'planned', id: it.id, key: 'plan:' + it.id, title: title, body: body, sticky: true }
    };
  }
  /* Saisies prévues dont l'heure est passée, pas encore confirmées */
  function plannedDue(data, now) {
    return (data.planned || []).filter(function (x) { return x.ts <= now; }).sort(function (a, b) { return a.ts - b.ts; });
  }

  /* Comprimés périmés à jeter : on regarde le stock RÉEL du moment (pas de prévision).
     Chaque jour, tant qu'un lot est périmé et qu'il en reste dans le stock, un rappel est prévu.
     L'appli refait ce calcul à chaque ouverture et à chaque « Fait » : dès que le lot est épuisé ou « jeté », les rappels disparaissent.
     [{ drug, lot, day, ts, expired (déjà périmé aujourd'hui), count, text }] */
  function expiredReminders(data, now, horizonDays) {
    var out = [], set = data.pharmacySettings || defaultPharmacySettings();
    var today = startOfDay(now), horizon = horizonDays == null ? 7 : horizonDays;
    /* traitements en cours (stock réel du moment) et anciens médicaments gardés « au cas où » (stock à l'arrêt) */
    var sources = (data.drugs || []).map(function (d) { return { d: d, lots: lotsAt(d, now, data), old: false }; })
      .concat((data.oldDrugs || []).map(function (o) { return { d: o, lots: o.lotsLeft || [], old: true }; }));
    sources.forEach(function (src) {
      var d = src.d;
      (src.lots || []).forEach(function (l) {
        var e = expiryDay(l);
        if (e == null || !(l.count > 0.0001)) return;
        var first = addDays(e, 1);
        var text = d.name + (src.old ? ' (ancien traitement)' : '') + ' : ' + fmtNum(l.count) + (l.count > 1 ? ' comprimés' : ' comprimé') + (l.strength ? ' de ' + l.strength : '') + (l.count > 1 ? ' périmés' : ' périmé') + ' (' + fmtExpiry(l) + ')';
        var base = { drug: d, lot: l, count: l.count, expired: first <= today, text: text };
        for (var day = Math.max(first, today); day <= addDays(today, horizon); day = addDays(day, 1)) {
          out.push(Object.assign({ day: day, ts: atTime(day, set.time) }, base));
        }
      });
    });
    return out.sort(function (a, b) { return a.day - b.day; });
  }

  /* Pour chaque médicament (en cours ou gardé) : la date de péremption la plus proche des comprimés encore en stock */
  function expiryOverview(data, now) {
    var out = [];
    (data.drugs || []).map(function (d) { return { d: d, lots: lotsAt(d, now, data) || [], old: false }; })
      .concat((data.oldDrugs || []).map(function (o) { return { d: o, lots: o.lotsLeft || [], old: true }; }))
      .forEach(function (src) {
        var best = null;
        src.lots.forEach(function (l) {
          var e = expiryDay(l);
          if (e == null || !(l.count > 0.0001)) return;
          if (!best || e < best.e) best = { e: e, lot: l };
        });
        if (best) out.push({ drug: src.d, old: src.old, day: best.e, lot: best.lot, days: Math.round((best.e - startOfDay(now)) / DAYMS) });
      });
    return out.sort(function (a, b) { return a.day - b.day; });
  }

  /* Évolution des symptômes : nombre de fois noté sur les `range` derniers jours,
     comparé aux `range` jours d'avant (et intensité moyenne quand elle est notée). */
  function symptomTrend(data, range, now) {
    var today = startOfDay(now), from = addDays(today, -(range - 1)), prevFrom = addDays(from, -range), end = addDays(today, 1);
    var labels = displayNames(data.symptoms || []), m = {};
    (data.symptoms || []).forEach(function (s) {
      var k = normName(s.name), ts = Number(s.ts);
      if (!k || !(ts >= prevFrom && ts < end)) return;
      var r = m[k] || (m[k] = { key: k, name: labels[k] || s.name, cur: 0, prev: 0, ci: [], pi: [] });
      var cur = ts >= from;
      if (cur) r.cur++; else r.prev++;
      if (s.intensity != null && s.intensity !== '' && isFinite(s.intensity)) (cur ? r.ci : r.pi).push(Number(s.intensity));
    });
    function avg(a) { return a.length ? Math.round(a.reduce(function (x, y) { return x + y; }, 0) / a.length * 10) / 10 : null; }
    var rows = Object.keys(m).map(function (k) {
      var r = m[k];
      return { name: r.name, cur: r.cur, prev: r.prev, diff: r.cur - r.prev, curInt: avg(r.ci), prevInt: avg(r.pi) };
    });
    var changed = rows.filter(function (r) { return r.diff !== 0; })
      .sort(function (a, b) { return (b.diff - a.diff) || a.name.localeCompare(b.name); });
    return { range: range, from: from, prevFrom: prevFrom, rows: changed, same: rows.filter(function (r) { return r.diff === 0; }) };
  }

  /* « dans 3 mois », « dans 12 jours », « périmé depuis 5 jours » */
  function untilText(days) {
    if (days < 0) { var p = -days; return 'périmé depuis ' + (p >= 60 ? Math.round(p / 30.4) + ' mois' : p + (p > 1 ? ' jours' : ' jour')); }
    if (days === 0) return 'dernier jour aujourd’hui';
    if (days < 60) return 'dans ' + days + (days > 1 ? ' jours' : ' jour');
    var m = Math.round(days / 30.4);
    if (m < 24) return 'dans ' + m + ' mois';
    var y = Math.floor(m / 12), r = m % 12;
    return 'dans ' + y + ' an' + (y > 1 ? 's' : '') + (r ? ' et ' + r + ' mois' : '');
  }

  /* Notification (ou bannière) « à jeter » pour une liste de rappels d'un même jour */
  function expiryNotice(list, day, ps) {
    ps = ps || defaultPharmacySettings();
    var body = list.map(function (r) { return r.text; }).join(' · ');
    var sticky = ps.expirySticky !== false;
    var title = list.length > 1 ? 'Médicaments périmés : à jeter' : 'Médicament périmé : à jeter';
    var lots = list.map(function (r) { return { drugId: r.drug.id, lotId: r.lot.id }; });
    return {
      kind: 'expiry', title: title, body: body, mode: ps.mode, sound: ps.sound, repeat: 0, repeats: [], sticky: sticky,
      extra: { kind: 'expiry', day: day, key: 'expiry:' + day, lots: lots, title: title, body: body, mode: ps.mode, sound: ps.sound, sticky: sticky }
    };
  }

  /* Bannière de l'accueil : comprimés périmés encore en stock aujourd'hui (sauf « Rappel demain » choisi aujourd'hui) */
  function expiryBanner(data, now) {
    var today = startOfDay(now);
    if (data.expiryMute && today <= data.expiryMute) return null;
    var seen = {}, list = expiredReminders(data, now, 0).filter(function (r) {
      var k = r.drug.id + '|' + r.lot.id;
      if (!r.expired || seen[k]) return false;
      seen[k] = 1; return true;
    });
    return list.length ? expiryNotice(list, today, data.pharmacySettings) : null;
  }

  /* « Fait » sur la notification des périmés : retire les lots encore en stock */
  function discardLots(data, lots, now) {
    var n = 0;
    (lots || []).forEach(function (x) {
      var d = (data.drugs || []).filter(function (y) { return y.id === x.drugId; })[0];
      if (d) { if (discardLot(d, x.lotId, now, data)) n++; return; }
      /* ancien médicament : on retire le lot de son stock à l'arrêt */
      var o = (data.oldDrugs || []).filter(function (y) { return y.id === x.drugId; })[0];
      if (!o || !o.lotsLeft) return;
      var before = o.lotsLeft.length;
      o.lotsLeft = o.lotsLeft.filter(function (l) { return l.id !== x.lotId; });
      if (o.lotsLeft.length !== before) { o.stockLeft = lotsTotal(o.lotsLeft); n++; }
    });
    return n;
  }

  /* Prises en retard aujourd'hui : heure passée, médicaments prévus, pas encore « Fait » */
  function lateSlots(data, now) {
    var today = startOfDay(now), out = [];
    SLOT_KEYS.forEach(function (k) {
      var cfg = (data.slots || {})[k];
      if (!cfg || !cfg.enabled || atTime(today, cfg.time) > now || takenOn(data, k, today)) return;
      var list = slotDrugs(data, k, today, now);
      if (list.length) out.push({ slot: k, ts: atTime(today, cfg.time), list: list, cfg: cfg });
    });
    return out;
  }

  /* « Je les ai jetés » : retire un lot du stock */
  function discardLot(drug, lotId, now, data) {
    var lots = lotsAt(drug, now, data);
    if (!lots) return false;
    if (!lots.some(function (l) { return l.id === lotId && l.count > 0; })) return false;
    var keep = lots.filter(function (l) { return l.id !== lotId && l.count > 0; });
    var clean = cleanLots(keep, drug.strength);
    drug.stock = { asOf: now, lots: clean, count: lotsTotal(clean) };
    return true;
  }

  /* ---------- Infos sur les médicaments (action, effets indésirables) ---------- */

  function findInfo(data, name) {
    var k = normName(name);
    if (!k) return null;
    var list = data.drugs || [];
    for (var i = 0; i < list.length; i++) {
      if (normName(list[i].name) === k && (list[i].action || (list[i].sideEffects || []).length)) {
        return { action: list[i].action || '', sideEffects: list[i].sideEffects || [] };
      }
    }
    var mi = (data.medInfo || {})[k];
    return mi ? { action: mi.action || '', sideEffects: mi.sideEffects || [] } : null;
  }

  /* ---------- Causes possibles d'un symptôme ---------- */

  /* Groupes de mots qui désignent le même symptôme */
  var SYNONYMS = [
    ['maux de tete', 'mal de tete', 'cephalee', 'migraine'],
    ['nausee', 'envie de vomir', 'mal au coeur'],
    ['fatigue', 'asthenie', 'epuisement', 'manque d energie'],
    ['vertige', 'etourdissement'],
    ['douleur abdominale', 'douleurs abdominales', 'mal au ventre', 'maux de ventre', 'douleurs d estomac', 'mal a l estomac', 'maux d estomac'],
    ['brulure d estomac', 'brulures d estomac', 'remontee acide', 'remontees acides', 'reflux'],
    ['insomnie', 'troubles du sommeil', 'mal dormi'],
    ['palpitation', 'tachycardie'],
    ['diarrhee'],
    ['constipation'],
    ['anxiete', 'angoisse'],
    ['somnolence', 'envie de dormir'],
    ['sueur', 'transpiration'],
    ['tremblement'],
    ['bouche seche']
  ];

  function symKey(name) {
    var n = normName(name);
    if (!n) return '';
    for (var i = 0; i < SYNONYMS.length; i++) {
      for (var j = 0; j < SYNONYMS[i].length; j++) {
        if (n === SYNONYMS[i][j] || (' ' + n + ' ').indexOf(' ' + SYNONYMS[i][j]) >= 0) return SYNONYMS[i][0];
      }
    }
    return n.replace(/s\b/g, '');
  }

  function sameSymptom(a, b) {
    var ka = symKey(a), kb = symKey(b);
    return !!ka && ka === kb;
  }

  function hasSymptom(list, symptom) {
    return (list || []).some(function (x) { return sameSymptom(x, symptom); });
  }

  function recentChange(data, drugName, now) {
    var k = normName(drugName), best = null;
    (data.changes || []).forEach(function (c) {
      if (normName(c.name) === k && c.ts <= now && c.ts >= now - 30 * DAYMS && (!best || c.ts > best.ts)) best = c;
    });
    return best;
  }

  var CAUSE_ORDER = { stat: 3 };

  /* Symptômes fréquents de maladies courantes (liste générale, pas un diagnostic) : racines de mots cherchées dans le symptôme noté */
  var DISEASE_SYMPTOMS = [
    { keys: ['fibromyalg'], stems: ['douleur', 'mal de dos', 'dos', 'jambe', 'genou', 'bras', 'epaule', 'nuque', 'muscl', 'articul', 'raideur', 'fatigue', 'epuis', 'sommeil', 'insomn', 'tete', 'cephal', 'fourmill', 'engourd', 'decharge', 'temperature', 'froid', 'chaud', 'memoire', 'concentration', 'brouillard', 'ventre', 'colon'] },
    { keys: ['polyarthrite', 'arthrite rhumato'], stems: ['articul', 'genou', 'poignet', 'main', 'doigt', 'pied', 'cheville', 'epaule', 'raideur', 'gonfl', 'enfl', 'douleur', 'fatigue', 'fievre', 'temperature'] },
    { keys: ['hashimoto', 'hypothyro'], stems: ['fatigue', 'froid', 'temperature', 'poids', 'constipation', 'peau seche', 'cheveux', 'crampe', 'muscl', 'jambe', 'raideur', 'memoire', 'concentration', 'lenteur', 'regle', 'menstru', 'moral', 'depress', 'gonfl'] },
    { keys: ['hyperthyro', 'basedow'], stems: ['palpit', 'tachy', 'chaud', 'temperature', 'sueur', 'transpir', 'tremble', 'perte de poids', 'nervos', 'anxi', 'insomn', 'diarrh'] },
    { keys: ['endometriose'], stems: ['ventre', 'pelv', 'abdomin', 'regle', 'menstru', 'saignement', 'dos', 'jambe', 'sciati', 'fatigue', 'digest', 'nausee', 'uriner', 'rapport', 'ballonn'] },
    { keys: ['anxieu', 'anxiete', 'angoiss', 'panique'], stems: ['anxi', 'angoiss', 'panique', 'palpit', 'tachy', 'oppress', 'respir', 'insomn', 'sommeil', 'tension', 'muscl', 'nuque', 'tete', 'cephal', 'vertige', 'sueur', 'transpir', 'tremble', 'nausee', 'ventre', 'fatigue', 'concentration', 'temperature'] },
    { keys: ['depress'], stems: ['fatigue', 'epuis', 'sommeil', 'insomn', 'appetit', 'triste', 'moral', 'concentration', 'memoire', 'douleur', 'tete', 'dos'] },
    { keys: ['stress post', 'post traumat', 'tspt', 'ptsd'], stems: ['cauchemar', 'sommeil', 'insomn', 'anxi', 'angoiss', 'panique', 'sursaut', 'palpit', 'sueur', 'transpir', 'tete', 'concentration', 'irrit', 'tension', 'muscl'] },
    { keys: ['migraine'], stems: ['tete', 'cephal', 'migraine', 'nausee', 'vomi', 'lumiere', 'bruit', 'vertige', 'vision'] },
    { keys: ['lupus'], stems: ['articul', 'fatigue', 'fievre', 'temperature', 'peau', 'eruption', 'cheveux', 'douleur', 'gonfl'] },
    { keys: ['spondylarthrite', 'spondyl'], stems: ['dos', 'lomb', 'fesse', 'raideur', 'articul', 'talon', 'fatigue', 'douleur'] },
    { keys: ['diabete'], stems: ['soif', 'uriner', 'fatigue', 'vision', 'fourmill', 'engourd', 'poids', 'faim'] },
    { keys: ['asthme'], stems: ['respir', 'essouffl', 'toux', 'sifflement', 'oppress', 'poitrine'] },
    { keys: ['colon irritable', 'sii'], stems: ['ventre', 'abdomin', 'ballonn', 'diarrh', 'constipation', 'gaz', 'crampe', 'nausee'] },
    { keys: ['sopk', 'ovaires polykyst'], stems: ['regle', 'menstru', 'acne', 'poils', 'cheveux', 'poids', 'fatigue', 'ventre'] }
  ];
  /* Le symptôme fait-il partie des symptômes fréquents connus pour cette maladie ? */
  function knownDiseaseSymptom(diseaseName, symptom) {
    var dn = ' ' + normName(diseaseName) + ' ', sn = ' ' + normName(symptom) + ' ';
    for (var i = 0; i < DISEASE_SYMPTOMS.length; i++) {
      var e = DISEASE_SYMPTOMS[i];
      if (!e.keys.some(function (k) { return dn.indexOf(k) >= 0; })) continue;
      if (e.stems.some(function (st) { return sn.indexOf(st) >= 0; })) return true;
    }
    return false;
  }

  /*
    Pistes pour un symptôme : maladies dont il fait partie, traitements de fond et médicaments occasionnels
    dont il est un effet indésirable connu ou observé après les prises. analysis = résultat de analyze() (facultatif).
  */
  function causesFor(data, symptom, now, analysis, windowHours) {
    now = now || Date.now();
    var items = [];

    (data.diseases || []).forEach(function (d) {
      var mine = hasSymptom(d.symptoms, symptom), known = knownDiseaseSymptom(d.name, symptom);
      if (!mine && !known) return;
      items.push({ kind: 'disease', label: d.name, score: (mine ? 2 : 0) + (known ? 1.5 : 0),
        why: [mine ? 'Fait partie des symptômes que tu as indiqués pour cette maladie.' : '',
              known ? 'Symptôme fréquent de cette maladie (connaissances générales).' : ''].filter(Boolean).join(' ') });
    });

    (data.drugs || []).forEach(function (d) {
      if (!hasSymptom(d.sideEffects, symptom)) return;
      var ch = recentChange(data, d.name, now);
      items.push({ kind: 'drug', name: d.name, label: d.name + (d.strength ? ' ' + d.strength : ''), score: ch ? 4 : 1,
        why: 'Effet indésirable connu' + (d.action ? ' (' + d.action.toLowerCase() + ')' : '') + '.' +
          (ch ? ' Traitement modifié le ' + fmtDay(ch.ts) + ' : à surveiller de près.' : '') });
    });

    /* médicaments pris (traitement de fond ou « si besoin ») : effet connu ou signal dans ton carnet */
    var drugKey = {};
    items.forEach(function (it, i) { if (it.kind === 'drug') drugKey[normName(it.name || it.label)] = i; });
    var seen = {};
    var events = intakeEvents(data);
    events.forEach(function (m) {
      var k = normName(m.name);
      if (!k || seen[k]) return;
      seen[k] = true;
      var info = findInfo(data, m.name);
      var known = info && hasSymptom(info.sideEffects, symptom) && !(k in drugKey);
      var stat = null;
      if (analysis) {
        analysis.forEach(function (r) {
          if (normName(r.med) !== k || !r.enough) return;
          r.rows.forEach(function (row) {
            if (!sameSymptom(row.symptom, symptom)) return;
            var v = verdict(row, r.enough);
            if (row.newAfter >= 2 && (v.level === 'high' || v.level === 'mid')) stat = { row: row, level: v.level };
          });
        });
      }
      if (!known && !stat) return;
      var why = [];
      if (known) why.push('Effet indésirable connu' + (info.action ? ' (' + info.action.toLowerCase() + ')' : '') + '.');
      if (stat) why.push('Apparu après ' + stat.row.newAfter + ' prise(s) sur ' + stat.row.eligible + ' dans ton carnet' +
        (stat.row.baseline != null ? ' (en temps normal : ' + Math.round(stat.row.baseline * 100) + ' %)' : '') + '.');
      var sc = (known ? 1 : 0) + (stat ? (stat.level === 'high' ? 3 : 2) : 0);
      if (k in drugKey) { var it = items[drugKey[k]]; it.why += ' ' + why.join(' '); it.score += sc; return; }
      drugKey[k] = items.length;
      items.push({ kind: m.daily ? 'drug' : 'occasional', name: m.name, label: m.name, score: sc, why: why.join(' ') });
    });

    /* pris dans les W heures AVANT ce symptôme : piste possible, même sans effet connu */
    var W = (windowHours || 6) * HOUR;
    var occ = (data.symptoms || []).filter(function (x) { return sameSymptom(x.name, symptom); }).map(function (x) { return x.ts; }).sort(function (a, b) { return a - b; });
    if (occ.length) {
      var before = {};
      occ.forEach(function (st) {
        var took = {};
        events.forEach(function (m) {
          if (m.ts > st || m.ts < st - W) return;
          var k = normName(m.name);
          if (!took[k] || m.ts > took[k].ts) took[k] = m;
        });
        Object.keys(took).forEach(function (k) {
          var b = before[k] || (before[k] = { n: 0, m: took[k], st: st });
          b.n++;
          if (st >= b.st) { b.m = took[k]; b.st = st; }
        });
      });
      Object.keys(before).forEach(function (k) {
        var b = before[k];
        var txt = 'Pris dans les ' + (windowHours || 6) + ' h avant ' + (occ.length === 1 ? 'ce symptôme' : b.n + ' fois sur ' + occ.length + ' où tu l’as noté') +
          ' (dernière fois : pris le ' + fmtDay(b.m.ts) + ' à ' + fmtTime(b.m.ts) + ', symptôme à ' + fmtTime(b.st) + ').';
        var sc = 0.5 + (occ.length > 1 ? b.n / occ.length : 0);
        if (k in drugKey) { var it = items[drugKey[k]]; it.why += ' ' + txt; it.score += sc; return; }
        drugKey[k] = items.length;
        items.push({ kind: b.m.daily ? 'drug' : 'occasional', name: b.m.name, label: labelFor(b.m.name), score: sc, why: txt });
      });
    }

    function labelFor(name) {
      var d = matchDrug(data, name);
      return d ? d.name + (d.strength ? ' ' + d.strength : '') : name;
    }

    items.sort(function (a, b) { return b.score - a.score; });
    /* pourcentage approximatif : part de chaque piste, en gardant une part pour les autres causes (sommeil, stress, hasard…) */
    var OTHER = 2, tot = OTHER;
    items.forEach(function (it) { tot += it.score; });
    items.forEach(function (it) { it.pct = Math.max(5, Math.round(it.score / tot * 100 / 5) * 5); });
    return items.map(function (x) { return { kind: x.kind, label: x.label, why: x.why, pct: x.pct }; });
  }

  /* Recalcule et conserve les causes de chaque symptôme noté. Renvoie true si quelque chose a changé. */
  function updateCauses(data, now, windowHours) {
    now = now || Date.now();
    data.causes = data.causes || {};
    var analysis = analyze(data, windowHours || 6, now);
    var labels = displayNames(data.symptoms || []);
    var stats = {};
    (data.symptoms || []).forEach(function (s) {
      var k = symKey(s.name);
      if (!k) return;
      var e = stats[k] || (stats[k] = { count: 0, last: 0, names: [] });
      e.count++;
      var lt = Math.max(s.ts, s.endTs || 0);
      if (lt > e.last) e.last = lt;
      e.names.push(s);
    });
    var changed = false, next = {};
    Object.keys(stats).forEach(function (k) {
      var e = stats[k];
      var label = labels[normName(e.names[e.names.length - 1].name)] || e.names[0].name;
      var counts = {};
      e.names.forEach(function (s) { counts[s.name] = (counts[s.name] || 0) + 1; });
      label = Object.keys(counts).sort(function (a, b) { return counts[b] - counts[a]; })[0];
      var items = causesFor(data, label, now, analysis, windowHours || 6);
      var old = data.causes[k];
      var entry = { symptom: label, count: e.count, last: e.last, items: items, at: now };
      if (old && old.aiNote) entry.aiNote = old.aiNote;
      if (old && old.count === entry.count && old.last === entry.last && old.symptom === label &&
          JSON.stringify(old.items) === JSON.stringify(items)) {
        entry.at = old.at;
      } else changed = true;
      next[k] = entry;
    });
    if (Object.keys(next).length !== Object.keys(data.causes).length) changed = true;
    data.causes = next;
    return changed;
  }

  /* ---------- Profil de santé donné à l'IA ---------- */

  function buildProfile(data, now) {
    now = now || Date.now();
    var lines = [];
    var diseases = data.diseases || [];
    lines.push('Maladies : ' + (diseases.length ? diseases.map(function (d) {
      return d.name + (d.diagnosed ? ' (diagnostic ' + d.diagnosed.slice(0, 7) + ')' : '') +
        (d.symptoms && d.symptoms.length ? ', symptômes : ' + d.symptoms.join(', ') : '');
    }).join(' ; ') : 'aucune renseignée'));
    var drugs = data.drugs || [];
    lines.push('Traitements de fond : ' + (drugs.length ? drugs.map(function (d) {
      var dis = (data.diseases || []).filter(function (x) { return (d.diseaseIds || []).indexOf(x.id) >= 0; }).map(function (x) { return x.name; });
      return d.name + (d.strength ? ' ' + d.strength : '') + ' (' + [
        d.action || null,
        dis.length ? 'pour : ' + dis.join(', ') : null,
        'prises : ' + posologyText(d),
        (d.sideEffects || []).length ? 'effets indésirables possibles : ' + d.sideEffects.join(', ') : null
      ].filter(Boolean).join(' ; ') + ')';
    }).join(' ; ') : 'aucun renseigné'));
    var starts = (data.changes || []).filter(function (c) { return c.how === 'Début'; }).slice(-15).map(function (c) { return c.name + ' (' + ymd(c.ts) + ')'; });
    lines.push('Débuts de traitement déjà notés : ' + (starts.length ? starts.join(', ') : 'aucun'));
    var causes = data.causes || {};
    var cl = Object.keys(causes).filter(function (k) { return causes[k].items.length; }).slice(0, 12).map(function (k) {
      return causes[k].symptom + ' : ' + causes[k].items.map(function (i) { return i.label; }).join(', ');
    });
    if (cl.length) lines.push('Pistes déjà repérées par symptôme : ' + cl.join(' ; '));
    return lines.join('\n');
  }

  /* ---------- Fiches remplies par l'IA ---------- */

  function cleanList(arr, max) {
    var out = [], seen = {};
    (Array.isArray(arr) ? arr : []).forEach(function (x) {
      var t = String(x == null ? '' : x).trim();
      var k = normName(t);
      if (t && k && !seen[k] && out.length < (max || 10)) { seen[k] = 1; out.push(t.slice(0, 80)); }
    });
    return out;
  }

  var AI_RULES = 'Réponds UNIQUEMENT avec un objet JSON valide, en français. Ce sont des informations générales qui seront relues et corrigées par la personne : n\'invente rien, et si tu ne connais pas, renvoie des listes vides.';

  function buildDiseasePrompt(name) {
    return {
      system: 'Tâche : fiche maladie. Tu remplis un carnet de santé personnel.\n' + AI_RULES + '\n' +
        'Format : {"symptoms":["..."],"treatments":[{"name":"...","action":"..."}]}\n' +
        '- "symptoms" : 3 à 8 symptômes principaux de la maladie, en mots simples.\n' +
        '- "treatments" : 1 à 5 médicaments couramment prescrits en France (nom de la molécule ou de la spécialité), avec "action" = leur rôle en quelques mots (ex. "Anxiolytique", "Antidouleur").',
      user: 'Maladie : ' + name
    };
  }

  function parseDiseaseInfo(raw) {
    var o = extractJSON(raw);
    if (!o || typeof o !== 'object') return null;
    var tr = [];
    (Array.isArray(o.treatments) ? o.treatments : []).forEach(function (t) {
      if (t && String(t.name || '').trim() && tr.length < 6) tr.push({ name: String(t.name).trim().slice(0, 60), action: String(t.action || '').trim().slice(0, 60) });
    });
    return { symptoms: cleanList(o.symptoms, 8), treatments: tr };
  }

  function buildDrugPrompt(name) {
    return {
      system: 'Tâche : fiche médicament. Tu remplis un carnet de santé personnel.\n' + AI_RULES + '\n' +
        'Format : {"action":"...","sideEffects":["..."],"diseases":["..."]}\n' +
        '- "action" : le rôle du médicament en 1 à 4 mots (ex. "Anxiolytique", "Antidouleur", "Anti-inflammatoire").\n' +
        '- "sideEffects" : les effets indésirables les plus fréquents, 4 à 10, en mots simples.\n' +
        '- "diseases" : les maladies pour lesquelles il est le plus souvent prescrit (jusqu\'à 4).',
      user: 'Médicament : ' + name
    };
  }

  function parseDrugInfo(raw) {
    var o = extractJSON(raw);
    if (!o || typeof o !== 'object') return null;
    return { action: String(o.action || '').trim().slice(0, 60), sideEffects: cleanList(o.sideEffects, 10), diseases: cleanList(o.diseases, 4) };
  }

  function buildAdvicePrompt(symptom, data, now) {
    var key = symKey(symptom), c = (data.causes || {})[key];
    return {
      system: 'Tâche : avis sur un symptôme. Tu aides une personne qui a plusieurs maladies chroniques à comprendre d\'où peut venir un symptôme de son carnet.\n' +
        'Réponds UNIQUEMENT avec un objet JSON : {"note":"..."}.\n' +
        '"note" : 2 à 4 phrases simples, en tutoyant. Appuie-toi uniquement sur le profil et les pistes ci-dessous. Rappelle que ce sont des pistes et pas un diagnostic, et propose d\'en parler au médecin ou au pharmacien si le symptôme est fréquent. Ne dis jamais de changer ou d\'arrêter un traitement.\n\n' +
        'Profil :\n' + buildProfile(data, now) + '\n\nAnalyse du carnet :\n' + analysisDigest(data, data.settings && data.settings.windowHours || 6, now) +
        '\n\nPistes calculées pour ce symptôme : ' + (c && c.items.length ? c.items.map(function (i) { return i.label + ' (' + i.why + ')'; }).join(' ; ') : 'aucune'),
      user: 'Symptôme : ' + symptom + (c ? ' (noté ' + c.count + ' fois)' : '')
    };
  }

  function parseAdvice(raw) {
    var o = extractJSON(raw);
    if (o && typeof o === 'object' && typeof o.note === 'string' && o.note.trim()) return o.note.trim();
    return null;
  }


  /* ---------- Changement de traitement noté (calendrier ou chat) -> onglet Traitements ----------
     Début : ajoute le traitement (ou le ressort des anciens médicaments) ; Arrêt : le range dans les anciens ;
     Dose modifiée : la nouvelle dose (dernière valeur en mg du texte, ex. « de 50 mg à 100 mg ») devient la dose de chaque prise.
     Renvoie { action: 'added'|'restored'|'stopped'|'dose'|'none', drug, text } */
  function lastStrength(text) {
    var re = /(\d+(?:[.,]\d+)?)\s*(mg|g|µg|μg|mcg)\b/gi, m, last = null;
    while ((m = re.exec(String(text || '')))) last = m;
    return last ? cleanStrength(last[1] + ' ' + last[2]) : '';
  }

  function applyTreatmentChange(data, ch, now) {
    now = now || Date.now();
    var name = String(ch && ch.name || '').trim();
    if (!name) return { action: 'none', text: '' };
    var drug = matchDrug(data, name);
    var old = null;
    (data.oldDrugs || []).forEach(function (o) { if (!old && normName(o.name) === normName(name)) old = o; });
    var how = ch.how || '';
    var dose = lastStrength(ch.detail);
    var day = startOfDay(ch.ts || now);

    if (how === 'Arrêt') {
      if (!drug) return { action: 'none', text: '' };
      archiveDrug(data, drug.id, ch.ts || now);
      return { action: 'stopped', drug: drug, text: drug.name + ' rangé dans les anciens médicaments (Réglages).' };
    }
    if (how === 'Début' && !drug) {
      if (old) {
        drug = restoreDrug(data, old.id, now);
        if (dose) setDose(drug, dose, day);
        return { action: 'restored', drug: drug, text: drug.name + ' remis dans tes traitements' + (dose ? ' à ' + dose : '') + '.' };
      }
      drug = newDrug({ name: name, strength: dose });
      data.drugs.push(drug);
      return { action: 'added', drug: drug, text: name + (dose ? ' ' + dose : '') + ' ajouté dans Traitements : choisis ses prises dans sa fiche.' };
    }
    if ((how === 'Dose modifiée' || how === 'Début') && drug && dose) {
      if (cleanStrength(drug.strength) === dose && !(drug.steps || []).some(function (st) { return st.dose; })) return { action: 'none', drug: drug, text: '' };
      setDose(drug, dose, day);
      return { action: 'dose', drug: drug, text: drug.name + ' passé à ' + dose + ' par prise dans Traitements.' };
    }
    return { action: 'none', drug: drug, text: '' };
  }

  /* Nouvelle dose par prise à partir du jour day :
     dose fixe -> le dosage du traitement devient cette dose (le stock compose avec ce que tu as, ex. 2×50 mg) ;
     prise progressive -> l'étape en cours s'arrête la veille et une dernière étape à cette dose commence. */
  function setDose(drug, dose, day) {
    var steps = drug.steps || [];
    var progressive = steps.length > 1 || steps.some(function (st) { return st.dose; });
    var slots = drug.slots || [];
    if (!progressive) {
      var st0 = steps[0] || { until: '', doses: {} };
      var allOne = slots.every(function (k) { return !st0.doses || st0.doses[k] == null || Number(st0.doses[k]) === 1; });
      var oldMg = strengthMg(drug.strength), newMg = strengthMg(dose);
      if (!allOne && oldMg && newMg) {
        /* ex. 2 comprimés de 25 mg par prise -> 2 comprimés de 50 mg pour 100 mg : on garde le nombre, on ajuste le dosage */
        var n = slots.length ? Number(st0.doses[slots[0]]) || 1 : 1;
        drug.strength = cleanStrength(String(newMg / n).replace('.', ',') + ' mg');
      } else drug.strength = dose;
      drug.steps = [{ until: '', doses: st0.doses || {}, dose: '' }];
      return;
    }
    var keep = [];
    for (var i = 0; i < steps.length; i++) {
      var u = steps[i].until ? parseYmd(steps[i].until) : null;
      if (u != null && u < day) { keep.push(steps[i]); continue; }
      var prevEnd = addDays(day, -1);
      var startOfStep = i === 0 ? -Infinity : addDays(parseYmd(steps[i - 1].until), 1);
      if (startOfStep <= prevEnd) keep.push(Object.assign({}, steps[i], { until: ymd(prevEnd) }));
      break;
    }
    var doses = {};
    slots.forEach(function (k) { doses[k] = 1; });
    keep.push({ until: '', doses: doses, dose: dose });
    drug.steps = keep;
  }

  /* ---------- Diagnostics : synchronisés dans les deux sens avec la date de diagnostic des maladies ----------
     Une saisie « Diagnostic » du calendrier est reliée à sa maladie (diseaseId).
     - saisie créée ou modifiée -> la maladie est créée si besoin, sa date de diagnostic = date de la saisie ;
     - date renseignée ou changée dans la maladie -> la saisie du calendrier est créée ou déplacée ;
     - date effacée dans la maladie -> la saisie disparaît du calendrier ; saisie supprimée -> la date est effacée. */
  function diseaseOf(data, dg) {
    var list = data.diseases || [], found = null;
    if (dg.diseaseId) list.forEach(function (d) { if (!found && d.id === dg.diseaseId) found = d; });
    if (!found) list.forEach(function (d) { if (!found && normName(d.name) === normName(dg.name)) found = d; });
    return found;
  }
  function linkedEntries(data, dis) {
    return (data.diagnoses || []).filter(function (x) {
      return x.diseaseId ? x.diseaseId === dis.id : normName(x.name) === normName(dis.name);
    });
  }

  /* Renvoie { action: 'added' | 'dated' | 'none', disease } */
  function applyDiagnosis(data, dg) {
    var name = String(dg && dg.name || '').trim();
    if (!name) return { action: 'none' };
    data.diseases = data.diseases || [];
    var found = diseaseOf(data, dg);
    var day = ymd(dg.ts || Date.now());
    if (found) {
      dg.diseaseId = found.id;
      var other = (data.diseases || []).some(function (d) { return d !== found && normName(d.name) === normName(name); });
      if (normName(found.name) !== normName(name) && !other) found.name = name;
      if (found.diagnosed !== day) { found.diagnosed = day; return { action: 'dated', disease: found }; }
      return { action: 'none', disease: found };
    }
    var dis = { id: uid(), name: name, diagnosed: day, symptoms: [], note: '' };
    data.diseases.push(dis);
    dg.diseaseId = dis.id;
    return { action: 'added', disease: dis };
  }

  /* Maladie enregistrée -> calendrier. Renvoie 'added' | 'moved' | 'removed' | 'none' */
  function diseaseToCalendar(data, dis, now) {
    now = now || Date.now();
    data.diagnoses = data.diagnoses || [];
    var linked = linkedEntries(data, dis);
    var day = dis.diagnosed ? parseYmd(dis.diagnosed) : null;
    if (day == null) {
      if (!linked.length) return 'none';
      data.diagnoses = data.diagnoses.filter(function (x) { return linked.indexOf(x) < 0; });
      return 'removed';
    }
    var ts = Math.min(atTime(day, '12:00'), Math.max(day, now));
    if (!linked.length) {
      data.diagnoses.push({ id: uid(), name: dis.name, ts: ts, note: '', diseaseId: dis.id });
      return 'added';
    }
    var e = linked[0], changed = false;
    if (e.diseaseId !== dis.id) { e.diseaseId = dis.id; changed = true; }
    if (e.name !== dis.name) { e.name = dis.name; changed = true; }
    if (startOfDay(e.ts) !== day) { e.ts = ts; return 'moved'; }
    return changed ? 'moved' : 'none';
  }

  /* Saisie « Diagnostic » supprimée -> la date de la maladie est effacée */
  function diagnosisRemoved(data, dg) {
    var dis = diseaseOf(data, dg);
    if (!dis || linkedEntries(data, dis).length) return null;
    if (dis.diagnosed === ymd(dg.ts)) { dis.diagnosed = ''; return dis; }
    return null;
  }

  /* Maladie supprimée -> ses saisies « Diagnostic » aussi */
  function diseaseRemoved(data, dis) {
    var linked = linkedEntries(data, dis);
    data.diagnoses = (data.diagnoses || []).filter(function (x) { return linked.indexOf(x) < 0; });
    return linked.length;
  }

  /* Au démarrage et après un import : met les deux côtés d'accord (la date de la maladie fait foi) */
  function syncDiagnoses(data, now) {
    var changed = false;
    data.diagnoses = data.diagnoses || [];
    data.diagnoses.forEach(function (e) {
      if (!diseaseOf(data, e)) { applyDiagnosis(data, e); changed = true; }
      else if (!e.diseaseId) { e.diseaseId = diseaseOf(data, e).id; changed = true; }
    });
    (data.diseases || []).forEach(function (d) {
      var linked = linkedEntries(data, d);
      if (!d.diagnosed && linked.length) { d.diagnosed = ymd(linked[0].ts); changed = true; return; }
      if (diseaseToCalendar(data, d, now) !== 'none') changed = true;
    });
    return changed;
  }

  /* ---------- Sauvegarde / import ---------- */

  function emptyData() {
    return {
      symptoms: [], meds: [], changes: [], diagnoses: [], pharmacy: [], notes: [], taken: [], planned: [],
      diseases: [], drugs: [], oldDrugs: [], medInfo: {}, causes: {},
      slots: defaultSlots(), pharmacySettings: defaultPharmacySettings(),
      settings: { windowHours: 6, model: 'gemini-3.5-flash-lite', futureEntries: true, confirmPlanned: true }
    };
  }

  function copyObj(x) {
    var y = {};
    for (var p in x) if (Object.prototype.hasOwnProperty.call(x, p)) y[p] = x[p];
    return y;
  }

  /* Sauvegarde coupée (ex. une appli de notes qui s'arrête à 20 000 caractères) :
     on garde tout ce qui est complet et on referme proprement. Renvoie { obj, cut } ou null. */
  function repairTruncatedJson(text) {
    text = String(text || '').trim();
    try { return { obj: JSON.parse(text), cut: false }; } catch (e) { /* on tente la réparation */ }
    if (text.charAt(0) !== '{') return null;
    var stack = [], inStr = false, esc = false, safe = -1, safeStack = null;
    for (var i = 0; i < text.length; i++) {
      var c = text.charAt(i);
      if (inStr) {
        if (esc) esc = false;
        else if (c === '\\') esc = true;
        else if (c === '"') inStr = false;
        continue;
      }
      if (c === '"') inStr = true;
      else if (c === '{' || c === '[') stack.push(c);
      else if (c === '}' || c === ']') {
        stack.pop();
        if (stack.length) { safe = i + 1; safeStack = stack.slice(); }
      }
    }
    if (safe < 0) return null;
    var close = safeStack.slice().reverse().map(function (b) { return b === '{' ? '}' : ']'; }).join('');
    try { return { obj: JSON.parse(text.slice(0, safe) + close), cut: true, keptChars: safe, totalChars: text.length }; } catch (e) { return null; }
  }

  /* Sauvegarde découpée en petites parties (chacune est une sauvegarde valide qu'on importe l'une après l'autre),
     pour les applis qui coupent les longs textes. Réglages dans la 1re partie. */
  function splitBackup(obj, maxChars) {
    maxChars = maxChars || 8000;
    var parts = [], cur = {};
    var head = {};
    ['slots', 'pharmacySettings', 'settings', 'expiryMute'].forEach(function (k) { if (obj[k] != null) head[k] = obj[k]; });
    cur = head;
    function size(o) { return JSON.stringify(o).length; }
    function flush() { if (Object.keys(cur).length) parts.push(cur); cur = {}; }
    if (obj.medInfo && Object.keys(obj.medInfo).length) {
      Object.keys(obj.medInfo).forEach(function (k) {
        cur.medInfo = cur.medInfo || {};
        cur.medInfo[k] = obj.medInfo[k];
        if (size(cur) > maxChars && Object.keys(cur.medInfo).length > 1) { delete cur.medInfo[k]; flush(); cur.medInfo = {}; cur.medInfo[k] = obj.medInfo[k]; }
      });
    }
    ['diseases', 'drugs', 'oldDrugs', 'changes', 'diagnoses', 'pharmacy', 'planned', 'notes', 'meds', 'symptoms', 'taken'].forEach(function (k) {
      (Array.isArray(obj[k]) ? obj[k] : []).forEach(function (it) {
        cur[k] = cur[k] || [];
        cur[k].push(it);
        if (size(cur) > maxChars && (cur[k].length > 1 || Object.keys(cur).length > 1)) {
          cur[k].pop(); if (!cur[k].length) delete cur[k];
          flush(); cur[k] = [it];
        }
      });
    });
    flush();
    var n = parts.length;
    return parts.map(function (p, i) { return JSON.stringify(Object.assign({ partie: (i + 1) + '/' + n }, p)); });
  }

  function normalizeImported(obj) {
    if (!obj || typeof obj !== 'object') return null;
    var d = emptyData();
    ['symptoms', 'meds', 'changes', 'diagnoses', 'pharmacy', 'notes'].forEach(function (k) {
      if (!Array.isArray(obj[k])) return;
      d[k] = obj[k].filter(function (x) {
        return x && typeof x.ts === 'number' && isFinite(x.ts) && String(x.name || '').trim();
      }).map(function (x) {
        var y = copyObj(x);
        y.id = y.id || uid();
        return y;
      });
    });
    if (Array.isArray(obj.taken)) {
      d.taken = obj.taken.filter(function (x) { return x && SLOT_KEYS.indexOf(x.slot) >= 0 && isFinite(Number(x.day)) && isFinite(Number(x.ts)); })
        .map(function (x) { return { id: x.id || uid(), slot: x.slot, day: Number(x.day), ts: Number(x.ts) }; });
    }
    if (Array.isArray(obj.diseases)) {
      d.diseases = obj.diseases.filter(function (x) { return x && String(x.name || '').trim(); }).map(function (x) {
        var y = copyObj(x);
        y.id = y.id || uid();
        y.symptoms = cleanList(y.symptoms, 30);
        y.diagnosed = typeof y.diagnosed === 'string' ? y.diagnosed : '';
        y.note = typeof y.note === 'string' ? y.note : '';
        return y;
      });
    }
    function cleanDrug(x) {
      var y = newDrug(copyObj(x));
      y.diseaseIds = Array.isArray(x.diseaseIds) ? x.diseaseIds.slice() : [];
      y.slots = (Array.isArray(x.slots) ? x.slots : []).filter(function (k) { return SLOT_KEYS.indexOf(k) >= 0; });
      y.sideEffects = cleanList(x.sideEffects, 30);
      y.every = cleanEvery(x.every);
      y.stock = cleanStock(x.stock, y.strength);
      return y;
    }
    if (Array.isArray(obj.drugs)) {
      d.drugs = obj.drugs.filter(function (x) { return x && String(x.name || '').trim(); }).map(cleanDrug);
    }
    if (Array.isArray(obj.oldDrugs)) {
      d.oldDrugs = obj.oldDrugs.filter(function (x) { return x && String(x.name || '').trim(); }).map(function (x) {
        var y = cleanDrug(x);
        y.stoppedAt = isFinite(Number(x.stoppedAt)) ? Number(x.stoppedAt) : Date.now();
        y.stockLeft = x.stockLeft != null && isFinite(Number(x.stockLeft)) ? Number(x.stockLeft) : null;
        y.lotsLeft = Array.isArray(x.lotsLeft) ? cleanLots(x.lotsLeft, y.strength) : null;
        y.diseaseNames = cleanList(x.diseaseNames, 20);
        return y;
      });
    }
    if (obj.medInfo && typeof obj.medInfo === 'object') {
      Object.keys(obj.medInfo).forEach(function (k) {
        var m = obj.medInfo[k];
        if (m && typeof m === 'object') d.medInfo[k] = { action: String(m.action || ''), sideEffects: cleanList(m.sideEffects, 30) };
      });
    }
    if (obj.slots && typeof obj.slots === 'object') {
      SLOT_KEYS.forEach(function (k) { if (obj.slots[k]) d.slots[k] = Object.assign(d.slots[k], obj.slots[k]); });
    }
    if (obj.pharmacySettings && typeof obj.pharmacySettings === 'object') {
      d.pharmacySettings = Object.assign(d.pharmacySettings, obj.pharmacySettings);
    }
    if (obj.causes && typeof obj.causes === 'object') d.causes = obj.causes;
    if (obj.settings && typeof obj.settings === 'object') {
      ['windowHours', 'model', 'ambiance', 'futureEntries', 'confirmPlanned', 'ringVibrate', 'ringSilent', 'hiddenSuggest'].forEach(function (k) {
        if (obj.settings[k] !== undefined && obj.settings[k] !== null) d.settings[k] = obj.settings[k];
      });
    }
    if (isFinite(Number(obj.expiryMute)) && obj.expiryMute) d.expiryMute = Number(obj.expiryMute);
    if (Array.isArray(obj.planned)) d.planned = obj.planned.filter(function (x) {
      return x && KINDS.indexOf(x.kind) >= 0 && typeof x.ts === 'number' && isFinite(x.ts) && String(x.name || '').trim();
    }).map(function (x) { var y = copyObj(x); y.id = y.id || uid(); return y; });
    return d;
  }

  /* « Je ne prends plus ce traitement » : sort le traitement de la liste active (plus de rappel, de stock ni d'analyse)
     et le range, avec toutes ses informations, dans data.oldDrugs. */
  function archiveDrug(data, id, now) {
    var list = data.drugs || [], i, d = null;
    for (i = 0; i < list.length; i++) if (list[i].id === id) { d = list[i]; break; }
    if (!d) return null;
    var rec = JSON.parse(JSON.stringify(d));
    rec.stoppedAt = now;
    rec.stockLeft = stockAt(d, now, data);
    var ll = lotsAt(d, now, data);
    rec.lotsLeft = ll ? cleanLots(ll.filter(function (l) { return l.count > 0; }), d.strength) : null;
    rec.diseaseNames = (data.diseases || []).filter(function (x) { return (d.diseaseIds || []).indexOf(x.id) >= 0; }).map(function (x) { return x.name; });
    list.splice(i, 1);
    data.oldDrugs = data.oldDrugs || [];
    data.oldDrugs.push(rec);
    return rec;
  }

  function restoreDrug(data, id, now) {
    var list = data.oldDrugs || [], i, rec = null;
    for (i = 0; i < list.length; i++) if (list[i].id === id) { rec = list[i]; break; }
    if (!rec) return null;
    list.splice(i, 1);
    var ids = (data.diseases || []).map(function (x) { return x.id; });
    var d = newDrug(rec);
    d.diseaseIds = (rec.diseaseIds || []).filter(function (k) { return ids.indexOf(k) >= 0; });
    if (rec.lotsLeft && rec.lotsLeft.length) d.stock = { asOf: now, lots: cleanLots(rec.lotsLeft, d.strength), count: lotsTotal(rec.lotsLeft) };
    else d.stock = rec.stockLeft != null ? { count: rec.stockLeft, asOf: now } : null;
    data.drugs.push(d);
    return d;
  }

  return {
    archiveDrug: archiveDrug,
    expiryOverview: expiryOverview,
    untilText: untilText,
    symptomTrend: symptomTrend,
    knownDiseaseSymptom: knownDiseaseSymptom,
    plannedNotice: plannedNotice,
    plannedDue: plannedDue,
    PLAN_LABEL: PLAN_LABEL,
    applyDiagnosis: applyDiagnosis,
    diseaseToCalendar: diseaseToCalendar,
    diagnosisRemoved: diagnosisRemoved,
    diseaseRemoved: diseaseRemoved,
    syncDiagnoses: syncDiagnoses,
    dailyFromReported: dailyFromReported,
    intakeEvents: intakeEvents,
    fmtTime: fmtTime,
    expiryBanner: expiryBanner,
    discardLots: discardLots,
    lateSlots: lateSlots,
    applyTreatmentChange: applyTreatmentChange,
    lastStrength: lastStrength,
    restoreDrug: restoreDrug,
    cleanIcon: cleanIcon,
    HOUR: HOUR,
    DAYMS: DAYMS,
    KINDS: KINDS,
    ARRAY_OF: ARRAY_OF,
    SLOT_KEYS: SLOT_KEYS,
    SLOT_NAME: SLOT_NAME,
    SLOT_SHORT: SLOT_SHORT,
    SOUND_IDS: SOUND_IDS,
    RX: RX,
    normName: normName,
    uid: uid,
    startOfDay: startOfDay,
    addDays: addDays,
    ymd: ymd,
    parseYmd: parseYmd,
    fmtDay: fmtDay,
    fmtNum: fmtNum,
    dayDiff: dayDiff,
    toLocalInput: toLocalInput,
    toPromptNow: toPromptNow,
    displayNames: displayNames,
    topNames: topNames,
    monthGrid: monthGrid,
    entriesByDay: entriesByDay,
    emptyCounts: emptyCounts,
    isPeriod: isPeriod,
    spanText: spanText,
    hasStart: hasStart,
    analyze: analyze,
    analysisDigest: analysisDigest,
    verdict: verdict,
    defaultSlots: defaultSlots,
    defaultPharmacySettings: defaultPharmacySettings,
    newDrug: newDrug,
    activeStep: activeStep,
    dosesOn: dosesOn,
    dailyDose: dailyDose,
    dueOn: dueOn,
    cleanEvery: cleanEvery,
    everyText: everyText,
    nextDose: nextDose,
    slotDrugs: slotDrugs,
    takenOn: takenOn,
    markTaken: markTaken,
    unmarkTaken: unmarkTaken,
    medQty: medQty,
    matchDrug: matchDrug,
    stockAt: stockAt,
    expiredReminders: expiredReminders,
    discardLot: discardLot,
    lotsAt: lotsAt,
    forecast: forecast,
    planIntake: planIntake,
    planText: planText,
    doseShown: doseShown,
    doseAmountText: doseAmountText,
    strengthMg: strengthMg,
    cleanStrength: cleanStrength,
    cleanLots: cleanLots,
    cleanStock: cleanStock,
    lotsTotal: lotsTotal,
    expiryDay: expiryDay,
    byExpiry: byExpiry,
    fmtExpiry: fmtExpiry,
    fmtCount: fmtCount,
    slotRepeats: slotRepeats,
    delayText: delayText,
    RX_KEYS: RX_KEYS,
    RX_UNITS: RX_UNITS,
    rxInfo: rxInfo,
    rxEnd: rxEnd,
    cleanRxEvery: cleanRxEvery,
    guessRx: guessRx,
    stockInfo: stockInfo,
    dosesText: dosesText,
    posologyText: posologyText,
    reminderDay: reminderDay,
    atTime: atTime,
    pharmacyReminders: pharmacyReminders,
    upcomingNotifications: upcomingNotifications,
    findInfo: findInfo,
    symKey: symKey,
    sameSymptom: sameSymptom,
    causesFor: causesFor,
    updateCauses: updateCauses,
    buildProfile: buildProfile,
    buildDiseasePrompt: buildDiseasePrompt,
    parseDiseaseInfo: parseDiseaseInfo,
    buildDrugPrompt: buildDrugPrompt,
    parseDrugInfo: parseDrugInfo,
    buildAdvicePrompt: buildAdvicePrompt,
    parseAdvice: parseAdvice,
    parseAIResponse: parseAIResponse,
    parseChatResponse: parseChatResponse,
    buildChatSystem: buildChatSystem,
    buildChatContents: buildChatContents,
    summarizeForAI: summarizeForAI,
    emptyData: emptyData,
    normalizeImported: normalizeImported,
    repairTruncatedJson: repairTruncatedJson,
    splitBackup: splitBackup
  };
});

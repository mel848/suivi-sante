/* Notifications réelles (APK Android) : confiées au système via le plugin Capacitor « Local Notifications ».
   Dans un navigateur ou dans la démo, ce fichier ne fait rien. */
(function () {
  'use strict';
  var C = window.Capacitor;
  /* Renseigne l'écran « Rappels sur ce téléphone » (Réglages) si le module ne démarre pas */
  var info = window.__nativeInfo = { loaded: true, cap: !!C, platform: '', native: false, err: '' };
  if (!C) return;
  try { info.platform = C.getPlatform ? String(C.getPlatform()) : ''; } catch (e) { /* sans importance */ }
  try { info.native = !!(C.isNativePlatform && C.isNativePlatform()) || (!!info.platform && info.platform !== 'web'); } catch (e) { /* sans importance */ }
  if (!info.native) return;
  var LN;
  /* Sans outil de compilation, Capacitor ne fournit pas toujours registerPlugin : on prend alors le plugin déjà déclaré par l'application */
  try { LN = C.registerPlugin ? C.registerPlugin('LocalNotifications') : (C.Plugins && C.Plugins.LocalNotifications); } catch (e) { info.err = String(e && e.message || e); }
  if (!LN) { if (!info.err) info.err = 'plugin LocalNotifications introuvable'; return; }

  /* Module maison « SonRappel » (présent dans l'APK à partir de cette version) : son des rappels en mode vibreur / muet */
  var SR = null;
  /* uniquement s'il est vraiment présent : sinon les rappels resteraient sur le canal muet */
  try { if (C.isPluginAvailable && C.isPluginAvailable('SonRappel')) SR = C.registerPlugin ? C.registerPlugin('SonRappel') : (C.Plugins && C.Plugins.SonRappel); } catch (e) { SR = null; }
  info.sonRappel = !!SR;
  var ringSent = '';
  function ringPrefs() {
    var r = window.__suiviRing ? window.__suiviRing() : null;
    return { vibreur: r && r.vibreur || 'vibrate', muet: r && r.muet || 'none' };
  }
  /* Réglages par défaut (vibreur = vibre, muet = rien) : le téléphone gère seul, exactement comme avant */
  function managed() { var r = ringPrefs(); return !!SR && (r.vibreur !== 'vibrate' || r.muet !== 'none'); }
  function syncRing() {
    if (!SR) return Promise.resolve();
    var r = ringPrefs(), k = r.vibreur + '|' + r.muet;
    if (k === ringSent) return Promise.resolve();
    return Promise.resolve(SR.setPrefs(r)).then(function () { ringSent = k; }).catch(function (e) { note(e); });
  }
  /* Rappels avec son gérés par SonRappel : on garde l'heure et le son de chacun */
  function ringItems(list, keep) {
    return list.filter(function (o) { return o.__ring; }).map(function (o) {
      var it = { id: o.id, at: new Date(o.schedule.at).getTime(), sound: o.__ring, keep: !!keep };
      delete o.__ring;
      return it;
    });
  }
  function ringSchedule(list, replace, keep) {
    var items = ringItems(list, keep);
    if (!SR || (!replace && !items.length)) return Promise.resolve(true);
    return syncRing().then(function () { return SR.schedule({ items: items, replace: !!replace }); })
      .then(function () { return true; }, function (e) {
        /* le module ne répond pas : on revient aux canaux habituels (le téléphone gère le son comme avant) */
        note(e); SR = null; info.sonRappel = false; return false;
      });
  }

  var SOUNDS = ['carillon', 'doux', 'cloche', 'digital', 'radar'];
  var LABEL = { carillon: 'Carillon', doux: 'Doux', cloche: 'Cloche', digital: 'Digital', radar: 'Radar' };
  var ready = null;
  var queue = Promise.resolve();

  function channelFor(mode, sound) { return mode === 'sound' ? 'v3_' + (SOUNDS.indexOf(sound) >= 0 ? sound : 'carillon') : 'v3_silencieux'; }

  var lastErr = '';
  function note(e) { lastErr = (e && (e.message || e.errorMessage)) ? String(e.message || e.errorMessage) : String(e || ''); }

  /* Autorisation : revérifiée à chaque fois (l'utilisateur peut la changer dans les réglages du téléphone) */
  function ensurePermission() {
    return LN.checkPermissions().then(function (p) { return p.display === 'granted' ? p : LN.requestPermissions(); });
  }

  function setup() {
    var perm = ensurePermission().catch(function (e) { note(e); });
    if (!ready) {
      ready = perm.then(function () {
        /* importance 5 = fenêtre qui s'affiche par-dessus l'écran ; visibilité 1 = contenu lisible sur l'écran de verrouillage.
           « Silencieux » = même alerte visible, avec un fichier son muet et sans vibration. */
        var jobs = [LN.createChannel({ id: 'v3_silencieux', name: 'Rappels silencieux (visibles)', description: 'Rappel visible sans son ni vibration', importance: 5, visibility: 1, vibration: false, sound: 'silence.wav' })];
        SOUNDS.forEach(function (s) {
          jobs.push(LN.createChannel({ id: 'v3_' + s, name: 'Rappels de prise : ' + LABEL[s], description: 'Rappel bien visible avec le son « ' + LABEL[s] + ' »', importance: 5, visibility: 1, vibration: true, sound: s + '.wav' }));
        });
        jobs.push(LN.registerActionTypes({ types: [
          { id: 'PRISE', actions: [{ id: 'fait', title: 'Fait' }, { id: 'reporter', title: 'Reporter' }] },
          { id: 'PERIME', actions: [{ id: 'fait', title: 'Fait' }, { id: 'demain', title: 'Rappel demain' }] },
          { id: 'PREVU', actions: [{ id: 'fait', title: 'Fait' }, { id: 'rappel', title: 'Rappel' }, { id: 'annuler', title: 'Annuler' }] }
        ] }));
        return Promise.all(jobs.map(function (j) { return Promise.resolve(j).catch(function (e) { note(e); }); }));
      }).catch(function (e) { note(e); });
    }
    return Promise.all([perm, ready]);
  }

  /* Notification plus grande : titre en majuscules, un médicament par ligne, texte déplié (BigText) */
  function bigText(n) {
    var body = String(n.body || '');
    if (n.kind === 'expiry') {
      return body.split(' · ').map(function (p) { return '• ' + p; }).join('\n') +
        '\n\nÀ rapporter à la pharmacie. Appuie sur « Fait » une fois jetés, ou sur « Rappel demain ».';
    }
    if (n.kind === 'planned') return body + '\n\n« Fait » pour confirmer, « Rappel » pour décaler, ou « Annuler ».';
    if (n.kind !== 'slot') return body;
    var parts = body.split(' · ');
    var isList = parts.length > 1 || /\d/.test(body);
    var lines = isList ? parts.map(function (p) { return '• ' + p; }).join('\n') : body;
    return lines + '\n\nAppuie sur « Fait » quand c’est pris.';
  }

  function build(n, id, at) {
    var slot = n.kind === 'slot', exp = n.kind === 'expiry', plan = n.kind === 'planned';
    var o = {
      id: id, title: slot ? '🧬 ' + String(n.title || '').toUpperCase() : exp ? '🗑️ ' + String(n.title || '').toUpperCase() : plan ? '📅 ' + String(n.title || '').toUpperCase() : n.title, body: n.body, channelId: managed() && n.mode === 'sound' ? 'v3_silencieux' : channelFor(n.mode, n.sound),
      smallIcon: 'ic_stat_pill', iconColor: '#6d7dff',
      schedule: { at: new Date(at), allowWhileIdle: true }
    };
    if (managed() && n.mode === 'sound') o.__ring = SOUNDS.indexOf(n.sound) >= 0 ? n.sound : 'carillon';
    if (slot || exp || plan) { o.largeBody = bigText(n); o.summaryText = 'Suivi Santé'; }
    /* Saisie prévue : même format que les prises, avec « Fait », « Rappel » et « Annuler » */
    if (plan && n.extra) { o.actionTypeId = 'PREVU'; o.extra = n.extra; if (n.sticky !== false) { o.ongoing = true; o.autoCancel = false; } }
    /* texte long : affiché en entier quand on déplie la notification */
    else if (String(n.body || '').length > 40) { o.largeBody = n.body; o.summaryText = 'Suivi Santé'; }
    /* Médicaments périmés : même format que les prises, avec « Fait » et « Rappel demain » */
    if (exp && n.extra) { o.actionTypeId = 'PERIME'; o.extra = n.extra; if (n.sticky !== false) { o.ongoing = true; o.autoCancel = false; } }
    if (n.kind === 'slot' && n.extra) { o.actionTypeId = 'PRISE'; o.extra = n.extra; }
    /* Rappel de prise « collant » : il reste affiché tant qu'on n'a pas appuyé sur « Fait » (ou « Reporter ») */
    if (n.kind === 'slot' && n.sticky !== false) { o.ongoing = true; o.autoCancel = false; }
    return o;
  }

  /* Identifiants fixes par prise et par jour : on sait toujours retrouver TOUTES les notifications d'une prise,
     qu'elles soient encore à venir ou déjà affichées.
     100000 + jour * 100 + prise * 25 + n° du rappel (0 = premier, 1… = répétitions, 24 = rappel reporté) */
  var SLOTS = ['morning', 'noon', 'evening', 'bedtime']; /* l'ordre fixe les numéros de notification : ajouter à la fin */
  var SNOOZE_IDX = 24;
  function slotBase(slot, day) {
    var s = SLOTS.indexOf(slot);
    if (s < 0) return null;
    var dn = Math.round(Number(day) / 86400000);
    if (!isFinite(dn)) return null;
    return 100000 + (((dn % 4000) + 4000) % 4000) * 100 + s * 25;
  }
  /* Médicaments périmés : une notification par jour, 700000 + jour */
  function expiryId(day) {
    var dn = Math.round(Number(day) / 86400000);
    return isFinite(dn) ? 700000 + (((dn % 4000) + 4000) % 4000) : null;
  }
  var testIds = {};
  function idsForKey(key) {
    return baseIdsForKey(key).concat(testIds[key] || []);
  }
  /* Saisies prévues : 800000 + n° tiré de l'identifiant de la saisie */
  function planId(id) {
    var h = 0, t = String(id || '');
    for (var i = 0; i < t.length; i++) h = (h * 31 + t.charCodeAt(i)) % 90000;
    return 800000 + h;
  }
  function baseIdsForKey(key) {
    var p = String(key || '').split(':');
    if (p[0] === 'plan') return [{ id: planId(p.slice(1).join(':')) }];
    if (p[0] === 'expiry') { var e = expiryId(p[1]); return e == null ? [] : [{ id: e }]; }
    var base = slotBase(p[0], p[1]), out = [];
    if (base == null) return out;
    for (var i = 0; i <= SNOOZE_IDX; i++) out.push({ id: base + i });
    return out;
  }

  /* Retire toutes les notifications d'une prise : celles programmées ET celles déjà affichées */
  function cancelByKey(key, keepSnooze) {
    var ids = idsForKey(key);
    if (keepSnooze) { var sn = baseIdsForKey(key)[SNOOZE_IDX]; ids = ids.filter(function (x) { return !sn || x.id !== sn.id; }); }
    var extra = LN.getPending().then(function (p) {
      /* anciennes notifications (numérotées avant cette version) */
      return ((p && p.notifications) || []).filter(function (x) { return x.extra && x.extra.key === key && ids.every(function (y) { return y.id !== x.id; }); }).map(function (x) { return { id: x.id }; });
    }).catch(function () { return []; });
    return extra.then(function (old) {
      var all = ids.concat(old);
      if (!all.length) return null;
      if (SR) Promise.resolve(SR.cancel({ ids: all.map(function (x) { return x.id; }) })).catch(function () { /* sans importance */ });
      return Promise.resolve(LN.cancel({ notifications: all })).catch(function (e) { note(e); }).then(function () {
        return LN.removeDeliveredNotifications ? LN.removeDeliveredNotifications({ notifications: all }) : null;
      }).catch(function (e) { note(e); });
    });
  }

  /* Appui sur « Fait » / « Reporter » : transmis à l'application (mis en attente si elle démarre à peine) */
  try {
    LN.addListener('localNotificationActionPerformed', function (ev) {
      var extra = ev && ev.notification && ev.notification.extra;
      if (!extra || ev.actionId === 'tap') return;
      /* « Fait » ou « Reporter » sur l'une : on enlève tout de suite les autres notifications de la même prise */
      if (extra.key && (ev.actionId === 'fait' || ev.actionId === 'demain' || ev.actionId === 'annuler')) cancelByKey(extra.key).catch(function () { /* sans importance */ });
      else if (extra.key && LN.removeDeliveredNotifications) Promise.resolve(LN.removeDeliveredNotifications({ notifications: idsForKey(extra.key) })).catch(function () { /* sans importance */ });
      if (window.__suiviNotifAction) window.__suiviNotifAction(ev.actionId, extra);
      else (window.__suiviPending = window.__suiviPending || []).push({ actionId: ev.actionId, extra: extra });
    });
  } catch (e) { /* sans importance */ }

  /* Sauvegarde dans un fichier : Documents/SuiviSante sur le téléphone, puis le menu « Partager » (Drive, Mes fichiers, mail…) */
  function plugin(name) {
    try { return C.registerPlugin ? C.registerPlugin(name) : (C.Plugins && C.Plugins[name]); } catch (e) { return null; }
  }
  function saveFile(name, text) {
    var FS = plugin('Filesystem'), SH = plugin('Share');
    if (!FS) return Promise.reject(new Error('Filesystem absent'));
    var where = '';
    return Promise.resolve(FS.writeFile({ path: 'SuiviSante/' + name, data: text, directory: 'DOCUMENTS', encoding: 'utf8', recursive: true }))
      .then(function (r) { where = 'Documents/SuiviSante'; return r; }, function () {
        return FS.writeFile({ path: name, data: text, directory: 'CACHE', encoding: 'utf8' });
      })
      .then(function (r) {
        if (!SH || !r || !r.uri) return { where: where, shared: false };
        return Promise.resolve(SH.share({ title: name, text: 'Sauvegarde Suivi Santé', url: r.uri, dialogTitle: 'Enregistrer la sauvegarde' }))
          .then(function (res) { return { where: where, shared: true, app: res && res.activityType || '' }; },
                function () { return { where: where, shared: false, cancelled: true }; });
      });
  }

  window.SuiviNotif = {
    saveFile: saveFile,
    /* Programme les prochaines notifications (remplace les précédentes) */
    schedule: function (list) {
      var run = function () {
        return setup().then(syncRing).then(function () {
          return LN.getPending().then(function (p) {
            /* les rappels « reportés » restent en place : ils ne font pas partie de la programmation normale */
            var pend = ((p && p.notifications) || []).filter(function (x) { return !(x.extra && x.extra.snooze); });
            return pend.length ? LN.cancel({ notifications: pend.map(function (x) { return { id: x.id }; }) }) : null;
          }).catch(function (e) { note(e); });
        }).then(function () {
          var out = [], ph = 600000, now = Date.now(), srcOf = {};
          (list || []).forEach(function (n) {
            var base = n.kind === 'slot' && n.extra ? slotBase(n.extra.slot, n.extra.day) : n.kind === 'expiry' && n.extra ? expiryId(n.extra.day) : n.kind === 'planned' && n.extra ? planId(n.extra.id) : null;
            var reps = Array.isArray(n.repeats) ? n.repeats : (n.repeat ? [n.repeat] : []);
            var times = [n.ts].concat(reps.slice(0, SNOOZE_IDX - 1).map(function (m) { return n.ts + m * 60000; }));
            times.forEach(function (at, i) {
              if (at <= now + 2000) return; /* déjà passé */
              var nid = base != null ? base + i : ph++;
              srcOf[nid] = n;
              out.push(build(n, nid, at));
            });
          });
          /* rappels « collants » des jours passés restés affichés : on les retire (la journée est finie) */
          var stale = [], d0 = new Date(); d0.setHours(0, 0, 0, 0);
          for (var back = 1; back <= 7; back++) {
            var dd = new Date(d0); dd.setDate(dd.getDate() - back);
            SLOTS.concat(['expiry']).forEach(function (k) { stale = stale.concat(idsForKey(k + ':' + dd.getTime())); });
          }
          if (LN.removeDeliveredNotifications) Promise.resolve(LN.removeDeliveredNotifications({ notifications: stale })).catch(function () { /* sans importance */ });
          out.sort(function (a, b) { return a.schedule.at - b.schedule.at; });
          out = out.slice(0, 200);
          var keepOut = out.map(function (o) { return { id: o.id, at: o.schedule.at }; });
          return ringSchedule(out, true, false).then(function (ok) {
            if (!ok) out = out.map(function (o, i) {
              var src = srcOf[o.id];
              return src ? build(src, o.id, keepOut[i].at) : o;
            });
            return out.length ? LN.schedule({ notifications: out }) : null;
          });
        }).then(function () { lastErr = ''; }).catch(function (e) { note(e); });
      };
      queue = queue.then(run, run);
      return queue;
    },
    /* « Reporter » : même rappel dans N minutes (on retire les autres rappels de cette prise, affichés ou à venir) */
    snooze: function (extra, minutes) {
      var at = Date.now() + minutes * 60000;
      setup().then(function () { return cancelByKey(extra.key); }).then(function () {
        var base = slotBase(extra.slot, extra.day);
        var one = [build({ kind: 'slot', title: extra.title, body: extra.body, mode: extra.mode, sound: extra.sound, sticky: extra.sticky, extra: Object.assign({}, extra, { snooze: true }) }, base != null ? base + SNOOZE_IDX : 998000 + Math.floor(Math.random() * 999), at)];
        ringSchedule(one, false, true);
        return LN.schedule({ notifications: one });
      }).catch(function () { /* sans importance */ });
    },
    /* « Fait » : on retire tous les rappels de cette prise, affichés ou encore à venir */
    cancelKey: function (key) { setup().then(function () { return cancelByKey(key); }).catch(function () { /* sans importance */ }); },
    /* État des rappels, pour l'écran « Rappels sur ce téléphone » dans Réglages */
    diagnose: function () {
      var out = { perm: '?', exact: '', pending: [], err: '' };
      return Promise.resolve()
        .then(function () { return LN.checkPermissions(); }).then(function (p) { out.perm = p.display; }, function (e) { note(e); })
        .then(function () { return LN.checkExactNotificationSetting ? LN.checkExactNotificationSetting() : null; })
        .then(function (x) { if (x) out.exact = x.exact_alarm; }, function () { /* ancienne version du plugin */ })
        .then(function () { return LN.getPending(); })
        .then(function (p) {
          out.pending = ((p && p.notifications) || []).map(function (x) {
            var at = x.schedule && x.schedule.at ? new Date(x.schedule.at).getTime() : 0;
            return { at: at, title: x.title || '' };
          }).filter(function (x) { return x.at; }).sort(function (a, b) { return a.at - b.at; });
        }, function (e) { note(e); })
        .then(function () { out.err = lastErr; return out; });
    },
    /* Son en mode vibreur / muet : disponible seulement dans un APK construit avec cette version */
    ringAvailable: function () { return !!SR; },
    ringerMode: function () { return SR ? Promise.resolve(SR.ringerMode()).catch(function () { return null; }) : Promise.resolve(null); },
    askPermission: function () { return ensurePermission().then(function (p) { return p.display; }, function (e) { note(e); return 'denied'; }); },
    askExact: function () {
      return Promise.resolve().then(function () { return LN.changeExactNotificationSetting ? LN.changeExactNotificationSetting() : null; }).catch(function (e) { note(e); });
    },
    /* Bouton « Tester » : notification dans une seconde */
    show: function (n) {
      setup().then(function () {
        var tid = 999000 + Math.floor(Math.random() * 999);
        /* notification de test : on la retient pour pouvoir l'effacer avec « Fait » */
        if (n.extra && n.extra.key) (testIds[n.extra.key] = testIds[n.extra.key] || []).push({ id: tid });
        var one = [build(n, tid, Date.now() + 1200)];
        ringSchedule(one, false, true);
        return LN.schedule({ notifications: one });
      }).catch(function (e) {
        note(e);
        try { window.dispatchEvent(new CustomEvent('suivi-notif-error', { detail: lastErr })); } catch (x) { /* sans importance */ }
      });
    }
  };

  /* Au retour dans l'application : on reprogramme (les notifications couvrent 7 jours) */
  document.addEventListener('visibilitychange', function () { if (!document.hidden && window.__suiviResched) window.__suiviResched(); });
})();

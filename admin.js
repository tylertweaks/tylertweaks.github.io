/* ==========================================================================
   Tyler Tweaks — Verwaltung

   Diese Seite hat keine eigenen Rechte. Sie stellt genau das dar, was die
   Datenbank dem angemeldeten Konto herausgibt. Wer kein Admin ist, bekommt
   auf jede Abfrage eine leere Antwort — egal, ob er diese Datei verändert
   oder die Seite direkt aufruft.

   Der Admin darf auch nicht alles: sperren, entsperren, PC-Bindung lösen und
   eine Notiz hinterlegen. Schlüssel, Lizenztyp und Ablaufdatum sind auch für
   ihn unveränderlich — das ist in der Datenbank per Spaltenrecht festgelegt.
   ========================================================================== */

(function () {
  'use strict';

  if (!window.TT) return;
  var db = TT.db;

  TT.grundgeruest();
  TT.navAufbauen();

  var daten = {
    bestellungen: [], lizenzen: [], kunden: [], zahlungen: [], produkte: [],
    rabatte: [], rabattNutzung: {}
  };
  var kundeNach = {};

  /* ====================================================================
     Start
     ==================================================================== */
  (async function start() {
    if (TT.startFehler) {
      document.getElementById('laden').textContent = TT.startFehler;
      return;
    }

    var sitzung = await TT.schuetzen();
    if (!sitzung) return;

    var profil = await TT.profil(true);

    if (!profil || !profil.is_admin) {
      document.getElementById('laden').hidden = true;
      document.getElementById('kein-zugriff').hidden = false;
      return;
    }

    if (!(await zweiterFaktor())) return;

    document.getElementById('a-email').textContent = sitzung.user.email;

    await ladeAlles();

    document.getElementById('laden').hidden = true;
    document.getElementById('admin').hidden = false;

    allesZeichnen();
  })();

  /* ====================================================================
     Zweiter Schritt (2FA mit Authentifizierungs-App)

     Ein geklautes Passwort allein öffnet die Verwaltung nicht mehr. Nach der
     Anmeldung verlangt diese Seite einen Code aus einer App (TOTP). Beim
     ersten Mal richtet sie die App per QR-Code ein.

     Die eigentliche Schranke ist die Datenbank: is_admin() gibt nur dann
     true zurück, wenn die Sitzung mit zweitem Faktor bestätigt ist (aal2,
     siehe backend/24-admin-2fa.sql im App-Repository). Wer diese
     Datei umgeht, bekommt trotzdem keine Daten.

     Handy verloren? Im Supabase-Dashboard (SQL Editor):
       delete from auth.mfa_factors where user_id = '<deine user id>';
     Danach richtet die Seite beim nächsten Besuch einen neuen Faktor ein.
     ==================================================================== */
  async function zweiterFaktor() {
    var mfa = db.auth.mfa;
    var stufe = await mfa.getAuthenticatorAssuranceLevel();
    if (!stufe.error && stufe.data && stufe.data.currentLevel === 'aal2') return true;

    var liste = await mfa.listFactors();
    if (liste.error) {
      document.getElementById('laden').textContent =
        'Der zweite Schritt konnte nicht geladen werden: ' + liste.error.message;
      return false;
    }

    var fertig = (liste.data.totp || []).filter(function (f) { return f.status === 'verified'; });
    var faktorId;

    if (fertig.length) {
      faktorId = fertig[0].id;
      document.getElementById('zf-abfrage').hidden = false;
    } else {
      // Halb eingerichtete Faktoren von einem abgebrochenen Versuch entfernen,
      // sonst lehnt Supabase eine neue Einrichtung ab.
      var alle = (liste.data.all || []).filter(function (f) { return f.status !== 'verified'; });
      for (var i = 0; i < alle.length; i++) {
        await mfa.unenroll({ factorId: alle[i].id });
      }
      var neu = await mfa.enroll({ factorType: 'totp', friendlyName: 'Tyler Verwaltung' });
      if (neu.error) {
        document.getElementById('laden').textContent =
          'Der zweite Schritt konnte nicht eingerichtet werden: ' + neu.error.message;
        return false;
      }
      faktorId = neu.data.id;
      var qr = neu.data.totp.qr_code || '';
      // Supabase liefert das SVG als data:-Adresse mit ROHEM SVG dahinter.
      // Darin stehen Zeichen wie "#", die eine Adresse abschneiden — das Bild
      // kam dann kaputt an und ließ sich nicht scannen. Deshalb das SVG
      // herauslösen und sauber kodiert neu zusammensetzen.
      var svg = qr.indexOf('data:') === 0 ? qr.slice(qr.indexOf(',') + 1) : qr;
      if (svg.indexOf('<') === -1) {
        try { svg = decodeURIComponent(svg); } catch (e) { /* bleibt wie es ist */ }
      }
      document.getElementById('zf-qr').src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg);
      document.getElementById('zf-geheim').textContent = neu.data.totp.secret;
      document.getElementById('zf-einrichten').hidden = false;
    }

    document.getElementById('laden').hidden = true;
    document.getElementById('zweiter-faktor').hidden = false;
    var feld = document.getElementById('zf-code');
    feld.focus();

    return new Promise(function (fertigMelden) {
      document.getElementById('zf-form').addEventListener('submit', async function (e) {
        e.preventDefault();
        var code = feld.value.replace(/\s+/g, '');
        if (!/^\d{6}$/.test(code)) {
          return TT.melden('zf-meldung', 'Der Code hat sechs Ziffern.');
        }
        var knopf = document.getElementById('zf-knopf');
        knopf.disabled = true;
        var erg = await mfa.challengeAndVerify({ factorId: faktorId, code: code });
        knopf.disabled = false;
        if (erg.error) {
          feld.value = '';
          feld.focus();
          return TT.melden('zf-meldung', 'Der Code stimmt nicht oder ist abgelaufen. Nimm den aktuellen aus der App.');
        }
        document.getElementById('zweiter-faktor').hidden = true;
        document.getElementById('laden').hidden = false;
        fertigMelden(true);
      });
    });
  }

  async function ladeAlles() {
    var e = await Promise.all([
      db.from('orders')
        .select('id, order_no, user_id, product_slug, product_name, price, currency, coupon_code, payment_provider, payment_status, paypal_order_id, paypal_capture_id, paid_at, created_at')
        .order('created_at', { ascending: false }).limit(500),

      db.from('licenses')
        .select('id, key, type, expires_at, created_at, activated_at, last_seen_at, revoked, hwid, hwid_reset_at, note, user_id, order_id, product_slug')
        .order('created_at', { ascending: false }).limit(500),

      db.from('profiles')
        .select('id, email, name, is_admin, created_at')
        .order('created_at', { ascending: false }).limit(500),

      db.from('payments')
        .select('id, order_id, paypal_order_id, paypal_capture_id, event_type, status, amount, currency, payer_email, created_at')
        .order('created_at', { ascending: false }).limit(300),

      ladeProdukte()
    ]);

    daten.bestellungen = e[0].data || [];
    daten.lizenzen     = e[1].data || [];
    daten.kunden       = e[2].data || [];
    daten.zahlungen    = e[3].data || [];
    daten.produkte     = e[4].data || [];

    await ladeRabatte();

    kundeNach = {};
    daten.kunden.forEach(function (k) { kundeNach[k.id] = k; });

    var fehler = e.filter(function (x) { return x.error; });
    if (fehler.length) {
      console.error('Verwaltung laden:', fehler.map(function (f) { return f.error; }));
      TT.melden('meldung',
        'Ein Teil der Daten konnte nicht geladen werden. Lade die Seite neu.', 'error');
    }
  }

  /* ====================================================================
     Bereiche
     ==================================================================== */
  var BEREICHE = ['vergeben', 'bestellungen', 'lizenzen', 'kunden', 'zahlungen', 'produkte', 'rabatte', 'besucher'];

  document.getElementById('admin-nav').addEventListener('click', function (e) {
    var knopf = e.target.closest('button[data-ziel]');
    if (!knopf) return;

    BEREICHE.forEach(function (b) {
      var el = document.getElementById('abereich-' + b);
      if (el) el.hidden = b !== knopf.dataset.ziel;
    });
    document.querySelectorAll('#admin-nav button').forEach(function (k) {
      k.classList.toggle('an', k === knopf);
    });

    // Die Zahlen werden erst beim Öffnen geholt, nicht bei jedem Start der Seite.
    if (knopf.dataset.ziel === 'besucher') besucherLaden();
  });

  document.getElementById('neu-laden').addEventListener('click', async function () {
    this.disabled = true;
    this.textContent = 'Lädt …';
    await ladeAlles();
    allesZeichnen();
    if (!document.getElementById('abereich-besucher').hidden) await besucherLaden();
    this.disabled = false;
    this.textContent = 'Neu laden';
    TT.melden('meldung', '');
  });

  /* ====================================================================
     Zeichnen
     ==================================================================== */
  function allesZeichnen() {
    problemeZeichnen();
    kennzahlen();
    vergabeVorbereiten();
    bestellungenZeichnen();
    lizenzenZeichnen();
    kundenZeichnen();
    zahlungenZeichnen();
    produkteZeichnen();
    rabatteZeichnen();
  }

  /* ====================================================================
     Rabattcodes

     Lesen darf die Verwaltung die Tabelle coupons direkt (Policy
     "rabattcodes: nur admin" aus 08). Schreiben geht nur über die
     Funktionen admin_coupon_* aus 17-rabattcodes-verwalten.sql — die prüfen
     selbst, ob der Aufrufer Admin ist. Diese Seite ist nur das Formular.
     ==================================================================== */
  var RABATT_FEHLER = {
    not_admin: 'Dein Konto hat keine Adminrechte.',
    invalid_code: 'Der Code darf nur Buchstaben, Ziffern, - und _ enthalten (2 bis 30 Zeichen).',
    invalid_percent: 'Der Rabatt muss zwischen 1 und 90 Prozent liegen.',
    invalid_limit: 'Die Höchstzahl muss mindestens 1 sein — oder leer bleiben.'
  };

  function rabattFehler(erg, wo) {
    console.error(wo + ':', erg.error);
    var text = String(erg.error.message || '');
    var fehlt = erg.error.code === 'PGRST202' || /could not find the function/i.test(text);
    if (fehlt) {
      document.getElementById('rabatt-nicht-bereit').hidden = false;
      return 'Diese Funktion ist noch nicht eingerichtet — siehe Hinweis oben.';
    }
    for (var schluessel in RABATT_FEHLER) {
      if (text.indexOf(schluessel) >= 0) return RABATT_FEHLER[schluessel];
    }
    return 'Das hat nicht geklappt. Sieh in der Konsole nach dem Grund.';
  }

  async function ladeRabatte() {
    var e = await Promise.all([
      db.from('coupons')
        .select('code, anzeige, prozent, aktiv, gueltig_bis, max_nutzungen, created_at')
        .order('created_at', { ascending: false }),
      db.rpc('admin_coupon_nutzung')
    ]);

    daten.rabatte = e[0].data || [];
    daten.rabattNutzung = {};
    (e[1].data || []).forEach(function (z) { daten.rabattNutzung[z.code] = Number(z.genutzt) || 0; });

    // Ohne Migration 17 fehlt nur die Nutzungszahl — die Liste geht trotzdem.
    if (e[1].error) console.warn('Rabatt-Nutzung:', e[1].error);
  }

  function rabatteZeichnen() {
    var jetzt = Date.now();

    var zeilen = daten.rabatte.map(function (r) {
      var abgelaufen = r.gueltig_bis && new Date(r.gueltig_bis).getTime() < jetzt;
      var genutzt = daten.rabattNutzung[r.code] || 0;
      var voll = r.max_nutzungen && genutzt >= r.max_nutzungen;

      var status = !r.aktiv ? { klasse: 'aus', text: 'ausgeschaltet' }
        : abgelaufen ? { klasse: 'aus', text: 'abgelaufen' }
        : voll ? { klasse: 'aus', text: 'aufgebraucht' }
        : { klasse: 'an', text: 'aktiv' };

      return '<tr>' +
        '<td><strong>' + TT.escape(r.code) + '</strong>' +
          (r.anzeige && r.anzeige !== r.code ? '<br><span class="zeile-klein">' + TT.escape(r.anzeige) + '</span>' : '') +
        '</td>' +
        '<td>' + TT.escape(r.prozent) + ' %</td>' +
        '<td>' + statusPunkt(status) + '</td>' +
        '<td>' + (r.gueltig_bis ? TT.escape(TT.datumZeit(r.gueltig_bis)) : '<span class="muted">ohne Ablauf</span>') + '</td>' +
        '<td>' + genutzt + (r.max_nutzungen ? ' / ' + TT.escape(r.max_nutzungen) : '') + '</td>' +
        '<td class="aktionen">' +
          '<button type="button" class="mini" data-rabatt-aktiv="' + (r.aktiv ? '0' : '1') + '" data-code="' + TT.escape(r.code) + '">' +
            (r.aktiv ? 'Ausschalten' : 'Einschalten') + '</button> ' +
          '<button type="button" class="mini" data-rabatt-bearbeiten data-code="' + TT.escape(r.code) + '">Bearbeiten</button> ' +
          '<button type="button" class="mini loeschen-rabatt" data-code="' + TT.escape(r.code) + '">Löschen</button>' +
        '</td>' +
      '</tr>';
    });

    tabelle('t-rabatte', ['Code', 'Rabatt', 'Status', 'Gültig bis', 'Genutzt', ''], zeilen,
      'Noch kein Rabattcode angelegt.');
  }

  var formRabatt = document.getElementById('form-rabatt');
  if (formRabatt) {
    formRabatt.addEventListener('submit', async function (e) {
      e.preventDefault();
      TT.melden('rabatt-meldung', '');

      var code = document.getElementById('r-code').value.trim().toUpperCase();
      var prozent = Number(document.getElementById('r-prozent').value);
      var anzeige = document.getElementById('r-anzeige').value.trim();
      var bis = document.getElementById('r-bis').value;   // JJJJ-MM-TT oder leer
      var maxRoh = document.getElementById('r-max').value.trim();

      if (!/^[A-Z0-9_-]{2,30}$/.test(code)) return TT.melden('rabatt-meldung', RABATT_FEHLER.invalid_code);
      if (!(prozent >= 1 && prozent <= 90) || Math.round(prozent) !== prozent) {
        return TT.melden('rabatt-meldung', RABATT_FEHLER.invalid_percent);
      }
      var max = maxRoh === '' ? null : Number(maxRoh);
      if (max !== null && !(max >= 1 && Math.round(max) === max)) {
        return TT.melden('rabatt-meldung', RABATT_FEHLER.invalid_limit);
      }

      // "Gültig bis" meint den ganzen Tag: bis 23:59:59 in der Zeitzone des Browsers.
      var gueltigBis = bis ? new Date(bis + 'T23:59:59').toISOString() : null;

      var knopf = formRabatt.querySelector('button[type="submit"]');
      knopf.disabled = true;
      var erg = await db.rpc('admin_coupon_speichern', {
        p_code: code,
        p_prozent: prozent,
        p_anzeige: anzeige || null,
        p_gueltig_bis: gueltigBis,
        p_max_nutzungen: max
      });
      knopf.disabled = false;

      if (erg.error) return TT.melden('rabatt-meldung', rabattFehler(erg, 'Rabattcode speichern'));

      formRabatt.reset();
      await ladeRabatte();
      rabatteZeichnen();
      TT.melden('rabatt-meldung', 'Code ' + code + ' mit ' + prozent + ' % gespeichert. Er wirkt ab sofort.', 'ok');
    });
  }

  document.addEventListener('click', async function (e) {
    var knopf = e.target.closest('button[data-rabatt-aktiv], button[data-rabatt-bearbeiten], button.loeschen-rabatt');
    if (!knopf) return;
    var code = knopf.dataset.code;
    TT.melden('rabatt-meldung', '');

    // Bearbeiten: nur das Formular mit den Werten füllen, gespeichert wird dort.
    if (knopf.hasAttribute('data-rabatt-bearbeiten')) {
      var r = daten.rabatte.filter(function (x) { return x.code === code; })[0];
      if (!r) return;
      document.getElementById('r-code').value = r.code;
      document.getElementById('r-prozent').value = r.prozent;
      document.getElementById('r-anzeige').value = r.anzeige && r.anzeige !== r.code ? r.anzeige : '';
      // sv-SE schreibt JJJJ-MM-TT, genau das Format eines Datumsfelds.
      document.getElementById('r-bis').value = r.gueltig_bis
        ? new Date(r.gueltig_bis).toLocaleDateString('sv-SE') : '';
      document.getElementById('r-max').value = r.max_nutzungen || '';
      document.getElementById('r-prozent').focus();
      formRabatt.scrollIntoView({ behavior: 'smooth', block: 'start' });
      return;
    }

    var erg, fertig;
    if (knopf.classList.contains('loeschen-rabatt')) {
      if (!confirm('Code ' + code + ' wirklich löschen?\n\n' +
                   'Er greift danach bei neuen Bestellungen nicht mehr. ' +
                   'Alte Bestellungen mit diesem Code bleiben, wie sie sind.')) return;
      knopf.disabled = true;
      erg = await db.rpc('admin_coupon_loeschen', { p_code: code });
      fertig = 'Code ' + code + ' gelöscht.';
    } else {
      var an = knopf.dataset.rabattAktiv === '1';
      knopf.disabled = true;
      erg = await db.rpc('admin_coupon_aktiv', { p_code: code, p_aktiv: an });
      fertig = 'Code ' + code + (an ? ' ist wieder eingeschaltet.' : ' ist ausgeschaltet und greift nicht mehr.');
    }
    knopf.disabled = false;

    if (erg.error) return TT.melden('rabatt-meldung', rabattFehler(erg, 'Rabattcode ändern'));

    await ladeRabatte();
    rabatteZeichnen();
    TT.melden('rabatt-meldung', fertig, 'ok');
  });

  /* Fälle, die sonst niemand bemerkt, bis der Kunde schreibt. Der Discord-
     Alarm der Edge Functions meldet sie im Moment, in dem sie entstehen —
     hier stehen sie, solange sie offen sind.

     Nur die letzten 30 Tage: Geladen werden höchstens 500 Lizenzen, und bei
     älteren Bestellungen könnte der Schlüssel schlicht außerhalb davon
     liegen. Das wäre ein Fehlalarm. */
  function problemeZeichnen() {
    var ziel = document.getElementById('probleme');
    if (!ziel) return;

    var produktNach = {};
    daten.produkte.forEach(function (p) { produktNach[p.slug] = p; });

    var mitLizenz = {};
    daten.lizenzen.forEach(function (l) { if (l.order_id) mitLizenz[l.order_id] = true; });

    var jetzt = Date.now();
    var probleme = [];

    daten.bestellungen.forEach(function (b) {
      var alter = jetzt - new Date(b.created_at).getTime();
      if (alter > 30 * 24 * 60 * 60 * 1000) return;

      var p = produktNach[b.product_slug];
      if (b.payment_status === 'paid' && p && p.license_type && !mitLizenz[b.id]) {
        probleme.push('Bestellung #' + b.order_no + ' (' + b.product_name + ') ist bezahlt, ' +
          'hat aber keinen Lizenzschlüssel. Vergib ihn unter „Lizenz vergeben“ mit Betrag 0.');
      }
      if (b.payment_provider === 'paypal' && b.payment_status === 'pending' && alter > 60 * 60 * 1000) {
        probleme.push('Bestellung #' + b.order_no + ' wartet seit ' + TT.datumZeit(b.created_at) +
          ' auf die Bestätigung durch PayPal. Sieh in deinem PayPal-Konto nach.');
      }
      // Über paypal.me: Hier wartest DU — auf das Geld und darauf, es zu bestätigen.
      if (b.payment_provider === 'paypal_privat' && b.payment_status === 'pending') {
        probleme.push('Bestellung #' + b.order_no + ' (' + b.product_name + ', ' +
          TT.geld(b.price, b.currency) + ') wartet auf Zahlung über paypal.me — Mitteilung ' +
          '„Bestellung #' + b.order_no + '“. Ist das Geld da: unter Bestellungen „Zahlung erhalten“.');
      }
    });

    ziel.hidden = !probleme.length;
    ziel.innerHTML = probleme.length
      ? '<strong>Braucht deine Aufmerksamkeit</strong><ul>' +
        probleme.map(function (t) { return '<li>' + TT.escape(t) + '</li>'; }).join('') +
        '</ul>'
      : '';
  }

  function kennzahlen() {
    var bezahlt = daten.bestellungen.filter(function (b) { return b.payment_status === 'paid'; });

    /* Getrennt ausweisen: Was über PayPal hereinkam, ist belegt. Was von Hand
       eingetragen wurde, hängt davon ab, was du beim Vergeben angegeben hast.
       Beides in eine Zahl zu werfen, hat zu einem Umsatz geführt, den es nie
       gab. */
    var summe = function (liste) {
      return liste.reduce(function (s, b) { return s + Number(b.price || 0); }, 0);
    };
    // paypal.me zählt zu PayPal: Das Geld ist dort angekommen, und du hast den
    // Eingang bestätigt, bevor die Bestellung auf "bezahlt" ging.
    var istPaypal = function (b) {
      return b.payment_provider === 'paypal' || b.payment_provider === 'paypal_privat';
    };
    var ueberPaypal = bezahlt.filter(istPaypal);
    var vonHand     = bezahlt.filter(function (b) { return !istPaypal(b); });

    var aktiv = daten.lizenzen.filter(function (l) { return TT.lizenzStatus(l).klasse === 'an'; });

    var karten = [
      { wert: TT.geld(summe(ueberPaypal) + summe(vonHand)), label: 'Umsatz gesamt' },
      { wert: TT.geld(summe(ueberPaypal)), label: 'davon über PayPal' },
      { wert: TT.geld(summe(vonHand)), label: 'davon von Hand' },
      { wert: aktiv.length, label: 'Aktive Lizenzen' },
      { wert: daten.kunden.length, label: 'Kunden' }
    ];

    document.getElementById('kennzahlen').innerHTML = karten.map(function (k) {
      return '<div class="kennzahl"><span class="wert">' + TT.escape(k.wert) +
        '</span><span class="label">' + TT.escape(k.label) + '</span></div>';
    }).join('');
  }

  function kundeText(userId) {
    var k = kundeNach[userId];
    if (!k) return '<span class="muted">unbekannt</span>';
    return TT.escape(k.name || '—') + '<br><span class="zeile-klein">' +
      TT.escape(k.email || '') + '</span>';
  }

  function statusPunkt(status) {
    return '<span class="status status-' + status.klasse + '">' +
      '<span class="punkt" aria-hidden="true"></span>' + TT.escape(status.text) + '</span>';
  }

  function tabelle(id, spalten, zeilen, leerText) {
    var el = document.getElementById(id);
    if (!zeilen.length) {
      el.innerHTML = '<tbody><tr><td class="leer">' + TT.escape(leerText) + '</td></tr></tbody>';
      return;
    }
    el.innerHTML =
      '<thead><tr>' + spalten.map(function (s) { return '<th>' + TT.escape(s) + '</th>'; }).join('') + '</tr></thead>' +
      '<tbody>' + zeilen.join('') + '</tbody>';
  }

  /* ====================================================================
     Lizenz von Hand vergeben

     Die eigentliche Arbeit macht admin_create_license() in der Datenbank.
     Die Funktion prüft dort selbst, ob der Aufrufer Admin ist — diese Seite
     ist also nur das Formular davor, keine Sicherheitsschranke.
     ==================================================================== */
  function vergabeVorbereiten() {
    var kunden = document.getElementById('v-kunde');
    var produkte = document.getElementById('v-produkt');
    if (!kunden || !produkte) return;

    kunden.innerHTML = daten.kunden.length
      ? daten.kunden.map(function (k) {
          var anzahl = daten.lizenzen.filter(function (l) { return l.user_id === k.id; }).length;
          return '<option value="' + TT.escape(k.id) + '">' +
            TT.escape(k.email || '—') +
            (k.name ? ' (' + TT.escape(k.name) + ')' : '') +
            (anzahl ? ' — ' + anzahl + ' Lizenz' + (anzahl === 1 ? '' : 'en') : '') +
            '</option>';
        }).join('')
      : '<option value="">Noch kein Kunde registriert</option>';

    produkte.innerHTML = daten.produkte
      .filter(function (p) { return p.active; })
      .map(function (p) {
        return '<option value="' + TT.escape(p.slug) + '">' +
          TT.escape(p.name) + ' — ' + TT.escape(TT.geld(p.price, p.currency)) +
          (p.license_type ? ' (' + TT.escape(TT.laufzeit(p.license_type)) + ')' : ' (ohne Lizenz)') +
          '</option>';
      }).join('');
  }

  var formVergeben = document.getElementById('form-vergeben');
  if (formVergeben) {
    formVergeben.addEventListener('submit', async function (e) {
      e.preventDefault();
      TT.melden('vergeben-meldung', '');

      var userId = document.getElementById('v-kunde').value;
      var slug   = document.getElementById('v-produkt').value;
      var notiz  = document.getElementById('v-notiz').value.trim();

      /* Leer = Produktpreis, 0 = kein Umsatz. Bewusst nicht auf den
         Produktpreis vorbelegt: Wer testet, soll nicht versehentlich
         Umsatz buchen. */
      var betragRoh = document.getElementById('v-betrag').value.trim();
      var betrag = betragRoh === '' ? null : Number(betragRoh.replace(',', '.'));
      if (betrag !== null && (!isFinite(betrag) || betrag < 0)) {
        return TT.melden('vergeben-meldung', 'Der Betrag sieht nicht richtig aus.');
      }

      if (!userId) {
        return TT.melden('vergeben-meldung',
          'Es ist noch kein Kunde registriert. Der Kunde muss sich zuerst auf der Website anmelden.');
      }

      var knopf = formVergeben.querySelector('button[type="submit"]');
      knopf.disabled = true;
      knopf.textContent = 'Wird erzeugt …';

      var erg = await db.rpc('admin_create_license', {
        p_user_id: userId,
        p_product_slug: slug,
        p_notiz: notiz || null,
        p_betrag: betrag
      });

      knopf.disabled = false;
      knopf.textContent = 'Lizenz erzeugen';

      if (erg.error) {
        console.error('Lizenz vergeben:', erg.error);

        // Die Funktion gibt es noch nicht -> das SQL fehlt.
        var fehlt = erg.error.code === 'PGRST202' ||
          /could not find the function|does not exist/i.test(String(erg.error.message || ''));
        if (fehlt) {
          document.getElementById('vergeben-nicht-bereit').hidden = false;
          return TT.melden('vergeben-meldung',
            'Diese Funktion ist noch nicht eingerichtet — siehe Hinweis oben.');
        }
        if (/not_admin/.test(String(erg.error.message || ''))) {
          return TT.melden('vergeben-meldung',
            'Dein Konto hat keine Adminrechte. Setz is_admin in der Tabelle profiles.');
        }
        return TT.melden('vergeben-meldung',
          'Die Lizenz konnte nicht erzeugt werden. Sieh in der Konsole nach dem Grund.');
      }

      var d = erg.data || {};
      document.getElementById('v-nummer').textContent = '#' + (d.order_no || '—');

      if (d.license_key) {
        document.getElementById('v-key').textContent = d.license_key;
        document.getElementById('v-key-bereich').hidden = false;
      } else {
        document.getElementById('v-key-bereich').hidden = true;
      }

      formVergeben.hidden = true;
      document.getElementById('vergeben-fertig').hidden = false;

      // Listen auffrischen, damit die neue Lizenz überall auftaucht
      await ladeAlles();
      allesZeichnen();
    });
  }

  var nochmal = document.getElementById('v-nochmal');
  if (nochmal) {
    nochmal.addEventListener('click', function () {
      document.getElementById('vergeben-fertig').hidden = true;
      document.getElementById('v-notiz').value = '';
      formVergeben.hidden = false;
      TT.melden('vergeben-meldung', '');
    });
  }

  var vKopieren = document.getElementById('v-kopieren');
  if (vKopieren) {
    vKopieren.addEventListener('click', async function () {
      var key = document.getElementById('v-key').textContent.trim();
      if (!key || key === '—') return;
      var ok = await TT.kopieren(key);
      vKopieren.textContent = ok ? 'Kopiert ✓' : 'Bitte markieren';
      setTimeout(function () { vKopieren.textContent = 'Key kopieren'; }, 2200);
    });
  }

  /* ---- Bestellungen ---------------------------------------------------- */
  function bestellungenZeichnen() {
    var suche = (document.getElementById('suche-bestellungen').value || '').toLowerCase().trim();

    var liste = daten.bestellungen.filter(function (b) {
      if (!suche) return true;
      var k = kundeNach[b.user_id] || {};
      return [b.order_no, b.product_name, b.product_slug, b.paypal_order_id, k.name, k.email]
        .join(' ').toLowerCase().indexOf(suche) >= 0;
    });

    var zeilen = liste.map(function (b) {
      var lizenz = daten.lizenzen.find(function (l) { return l.order_id === b.id; });
      return '<tr>' +
        '<td><strong>#' + TT.escape(b.order_no) + '</strong><br>' +
          '<span class="zeile-klein">' + TT.escape(TT.datumZeit(b.created_at)) + '</span></td>' +
        '<td>' + kundeText(b.user_id) + '</td>' +
        '<td>' + TT.escape(b.product_name) + '</td>' +
        '<td>' + TT.escape(TT.geld(b.price, b.currency)) +
          (b.coupon_code
            ? '<br><span class="zeile-klein">Code ' + TT.escape(b.coupon_code) + '</span>'
            : '') + '</td>' +
        '<td>' + statusPunkt(TT.zahlungStatus(b.payment_status, b.payment_provider)) + '</td>' +
        '<td class="mono klein">' +
          (b.payment_provider === 'paypal'
            ? TT.escape(b.paypal_order_id || '—')
            : b.payment_provider === 'paypal_privat'
              ? '<span class="merker">paypal.me</span>'
              : '<span class="merker">von Hand</span>') + '</td>' +
        '<td class="mono klein">' + (lizenz ? TT.escape(lizenz.key) : '<span class="muted">—</span>') + '</td>' +
        '<td class="aktionen">' +
          // Nur Handvergaben dürfen weg. Eine echte PayPal-Zahlung zu löschen
          // würde die Buchhaltung von deinem PayPal-Konto abkoppeln.
          //
          // Die Bedingung ist absichtlich dieselbe wie serverseitig in
          // admin_delete_manual_order ("<> 'manuell' -> not_manual"): positiv
          // auf 'manuell' prüfen, nicht negativ auf 'paypal'. Käme je ein
          // dritter Zahlweg dazu, böte die Oberfläche sonst einen Knopf an,
          // den die Datenbank anschließend ablehnt.
          (b.payment_provider === 'manuell'
            ? '<button type="button" class="mini loeschen" data-bestellung="' + TT.escape(b.id) +
              '" data-nr="' + TT.escape(b.order_no) + '">Löschen</button>'
            : privatAktionen(b) || '<span class="zeile-klein muted">—</span>') +
        '</td>' +
      '</tr>';
    });

    tabelle('t-bestellungen',
      ['Bestellung', 'Kunde', 'Produkt', 'Preis', 'Zahlung', 'Herkunft', 'Lizenz', ''],
      zeilen, 'Noch keine Bestellungen.');
  }

  document.getElementById('suche-bestellungen').addEventListener('input', bestellungenZeichnen);

  /* ---- Bestellungen über paypal.me ------------------------------------
     Offen: "Zahlung erhalten" (erst klicken, wenn das Geld in PayPal zu sehen
     ist — Betrag und Mitteilung vergleichen) oder "Stornieren".
     Bezahlt: "Erstattet", nachdem du in PayPal zurücküberwiesen hast. Die
     Arbeit machen die Funktionen aus 09-paypal-privat.sql; diese Seite ist
     nur das Formular davor. */
  function privatAktionen(b) {
    if (b.payment_provider !== 'paypal_privat') return '';
    var daten = ' data-bestellung="' + TT.escape(b.id) + '" data-nr="' + TT.escape(b.order_no) +
      '" data-betrag="' + TT.escape(TT.geld(b.price, b.currency)) + '"';

    if (b.payment_status === 'pending') {
      return '<button type="button" class="mini" data-privat="bestaetigen"' + daten + '>Zahlung erhalten</button>' +
        '<button type="button" class="mini" data-privat="stornieren"' + daten + '>Stornieren</button>';
    }
    if (b.payment_status === 'paid') {
      return '<button type="button" class="mini" data-privat="erstattet"' + daten + '>Erstattet</button>';
    }
    return '';
  }

  var PRIVAT = {
    bestaetigen: {
      rpc: 'admin_zahlung_bestaetigen',
      frage: function (k) {
        return 'Ist für Bestellung #' + k.dataset.nr + ' wirklich ' + k.dataset.betrag +
          ' in deinem PayPal eingegangen?\n\nDanach bekommt der Kunde sofort Lizenzschlüssel und Rechnung per E-Mail.';
      },
      fertig: function (d) {
        return 'Bestellung #' + d.order_no + ' ist bezahlt' +
          (d.license_key ? ' — Schlüssel ' + d.license_key + ' und Rechnung gehen per E-Mail raus.' : '.');
      }
    },
    stornieren: {
      rpc: 'admin_zahlung_stornieren',
      frage: function (k) {
        return 'Bestellung #' + k.dataset.nr + ' stornieren?\n\nNur tun, wenn keine Zahlung kommt. ' +
          'Der Kunde sieht sie danach als abgebrochen.';
      },
      fertig: function (d) { return 'Bestellung #' + d.order_no + ' ist storniert.'; }
    },
    erstattet: {
      rpc: 'admin_zahlung_erstattet',
      frage: function (k) {
        return 'Hast du ' + k.dataset.betrag + ' für Bestellung #' + k.dataset.nr +
          ' in PayPal zurücküberwiesen?\n\nDie Lizenz wird damit gesperrt.';
      },
      fertig: function (d) {
        return 'Bestellung #' + d.order_no + ' ist als erstattet markiert' +
          (d.gesperrt ? ', die Lizenz ist gesperrt.' : '.');
      }
    }
  };

  document.addEventListener('click', async function (e) {
    var knopf = e.target.closest('button[data-privat]');
    if (!knopf) return;

    var aktion = PRIVAT[knopf.dataset.privat];
    if (!aktion || !confirm(aktion.frage(knopf))) return;

    knopf.disabled = true;
    var erg = await db.rpc(aktion.rpc, { p_order_id: knopf.dataset.bestellung });
    knopf.disabled = false;

    if (erg.error) {
      console.error('paypal.me-Bestellung:', erg.error);
      var fehlt = erg.error.code === 'PGRST202' ||
        /could not find the function/i.test(String(erg.error.message || ''));
      return TT.melden('meldung',
        fehlt
          ? 'Diese Funktion ist noch nicht eingerichtet — führ 09-paypal-privat.sql im Supabase-SQL-Editor aus.'
          : 'Das hat nicht geklappt: ' + String(erg.error.message || 'unbekannter Fehler'), 'error');
    }

    await ladeAlles();
    allesZeichnen();
    TT.melden('meldung', aktion.fertig(erg.data || {}), 'ok');
  });

  /* ---- Handvergabe wieder entfernen ------------------------------------
     Für Testeinträge und Fehlgriffe. Löscht Bestellung und zugehörige
     Lizenz. Echte PayPal-Zahlungen sind davon ausgenommen — die stornierst
     du bei PayPal, dann setzt der Webhook sie automatisch auf erstattet. */
  document.addEventListener('click', async function (e) {
    var knopf = e.target.closest('.mini.loeschen');
    if (!knopf) return;

    var nr = knopf.dataset.nr;
    if (!confirm('Bestellung #' + nr + ' wirklich löschen?\n\n' +
                 'Die zugehörige Lizenz wird mitgelöscht und funktioniert ' +
                 'danach nicht mehr. Das lässt sich nicht rückgängig machen.')) return;

    knopf.disabled = true;
    var erg = await db.rpc('admin_delete_manual_order', { p_order_id: knopf.dataset.bestellung });
    knopf.disabled = false;

    if (erg.error) {
      console.error('Bestellung löschen:', erg.error);
      var fehlt = erg.error.code === 'PGRST202' ||
        /could not find the function/i.test(String(erg.error.message || ''));
      return TT.melden('meldung',
        fehlt
          ? 'Diese Funktion ist noch nicht eingerichtet — führ 04-korrekturen.sql im Supabase-SQL-Editor aus.'
          : 'Die Bestellung konnte nicht gelöscht werden.', 'error');
    }

    var d = erg.data || {};
    await ladeAlles();
    allesZeichnen();
    TT.melden('meldung',
      'Bestellung #' + (d.order_no || nr) + ' gelöscht' +
      (d.geloeschte_schluessel ? ' (Schlüssel ' + d.geloeschte_schluessel + ')' : '') + '.', 'ok');
  });

  /* ---- Lizenzen -------------------------------------------------------- */
  function lizenzenZeichnen() {
    var suche = (document.getElementById('suche-lizenzen').value || '').toLowerCase().trim();

    var liste = daten.lizenzen.filter(function (l) {
      if (!suche) return true;
      var k = kundeNach[l.user_id] || {};
      return [l.key, l.product_slug, l.type, l.note, k.name, k.email]
        .join(' ').toLowerCase().indexOf(suche) >= 0;
    });

    var zeilen = liste.map(function (l) {
      var status = TT.lizenzStatus(l);
      return '<tr>' +
        '<td class="mono">' + TT.escape(l.key) + '</td>' +
        '<td>' + kundeText(l.user_id) + '</td>' +
        '<td>' + TT.escape(TT.laufzeit(l.type)) + '</td>' +
        '<td>' + statusPunkt(status) + '</td>' +
        '<td>' + (l.expires_at
            ? TT.escape(TT.datum(l.expires_at)) + '<br><span class="zeile-klein">' +
              TT.escape(TT.restzeit(l.expires_at)) + '</span>'
            : '<span class="muted">unbegrenzt</span>') + '</td>' +
        '<td>' + (l.hwid
            ? '<span class="zeile-klein mono" title="' + TT.escape(l.hwid) + '">gebunden</span>'
            : '<span class="muted">frei</span>') +
          '<br><span class="zeile-klein">' +
          (l.last_seen_at ? 'zuletzt ' + TT.escape(TT.datum(l.last_seen_at)) : 'nie benutzt') +
          '</span>' +
          (l.hwid_reset_at
            ? '<br><span class="zeile-klein">vom Kunden gelöst ' + TT.escape(TT.datum(l.hwid_reset_at)) + '</span>'
            : '') +
          '</td>' +
        '<td class="aktionen">' +
          '<button type="button" class="mini" data-tun="' + (l.revoked ? 'entsperren' : 'sperren') +
            '" data-key="' + TT.escape(l.key) + '">' +
            (l.revoked ? 'Entsperren' : 'Sperren') + '</button>' +
          (l.hwid
            ? '<button type="button" class="mini" data-tun="pc-loesen" data-key="' +
              TT.escape(l.key) + '">PC lösen</button>'
            : '') +
          '<button type="button" class="mini" data-tun="notiz" data-key="' + TT.escape(l.key) +
            '" data-notiz="' + TT.escape(l.note || '') + '">Notiz</button>' +
        '</td>' +
      '</tr>' +
      (l.note
        ? '<tr class="notiz-zeile"><td colspan="7"><span class="zeile-klein">Notiz: ' +
          TT.escape(l.note) + '</span></td></tr>'
        : '');
    });

    tabelle('t-lizenzen',
      ['Lizenz-Key', 'Kunde', 'Laufzeit', 'Status', 'Ablauf', 'PC', ''],
      zeilen, 'Noch keine Lizenzen.');
  }

  document.getElementById('suche-lizenzen').addEventListener('input', lizenzenZeichnen);

  /* ---- Aktionen auf Lizenzen ------------------------------------------ */
  document.addEventListener('click', async function (e) {
    var knopf = e.target.closest('button[data-tun]');
    if (!knopf) return;

    var key = knopf.dataset.key;
    var tun = knopf.dataset.tun;
    var lizenz = daten.lizenzen.find(function (l) { return l.key === key; });
    if (!lizenz) return;

    var aenderung = null;

    if (tun === 'sperren') {
      if (!confirm('Lizenz ' + key + ' wirklich sperren?\n\n' +
                   'Die App lässt sich damit sofort nicht mehr starten.')) return;
      aenderung = { revoked: true };

    } else if (tun === 'entsperren') {
      aenderung = { revoked: false };

    } else if (tun === 'pc-loesen') {
      if (!confirm('Bindung an den PC lösen?\n\n' +
                   'Der Kunde kann die Lizenz danach auf einem anderen Rechner aktivieren.')) return;
      aenderung = { hwid: null };

    } else if (tun === 'notiz') {
      var neu = prompt('Notiz zu ' + key + ':', knopf.dataset.notiz || '');
      if (neu === null) return;
      aenderung = { note: neu.trim() || null };
    }

    if (!aenderung) return;

    knopf.disabled = true;
    var erg = await db.from('licenses').update(aenderung).eq('key', key);
    knopf.disabled = false;

    if (erg.error) {
      console.error('Lizenz ändern:', erg.error);
      return TT.melden('meldung',
        'Die Änderung wurde abgelehnt. Prüfe, ob dein Konto noch Adminrechte hat.', 'error');
    }

    Object.assign(lizenz, aenderung);
    lizenzenZeichnen();
    kennzahlen();
    TT.melden('meldung', 'Gespeichert.', 'ok');
  });

  /* ---- Kunden ---------------------------------------------------------- */
  function kundenZeichnen() {
    var suche = (document.getElementById('suche-kunden').value || '').toLowerCase().trim();

    var liste = daten.kunden.filter(function (k) {
      if (!suche) return true;
      return [k.name, k.email].join(' ').toLowerCase().indexOf(suche) >= 0;
    });

    var zeilen = liste.map(function (k) {
      var bestellungen = daten.bestellungen.filter(function (b) {
        return b.user_id === k.id && b.payment_status === 'paid';
      });
      var lizenzen = daten.lizenzen.filter(function (l) { return l.user_id === k.id; });
      var umsatz = bestellungen.reduce(function (s, b) { return s + Number(b.price || 0); }, 0);

      return '<tr>' +
        '<td><strong>' + TT.escape(k.name || '—') + '</strong>' +
          (k.is_admin ? ' <span class="merker">Admin</span>' : '') + '</td>' +
        '<td>' + TT.escape(k.email || '—') + '</td>' +
        '<td>' + TT.escape(TT.datum(k.created_at)) + '</td>' +
        '<td>' + bestellungen.length + '</td>' +
        '<td>' + lizenzen.length + '</td>' +
        '<td>' + TT.escape(TT.geld(umsatz)) + '</td>' +
      '</tr>';
    });

    tabelle('t-kunden',
      ['Name', 'E-Mail', 'Kunde seit', 'Bestellungen', 'Lizenzen', 'Umsatz'],
      zeilen, 'Noch keine Kunden.');
  }

  document.getElementById('suche-kunden').addEventListener('input', kundenZeichnen);

  /* ---- Zahlungen ------------------------------------------------------- */
  function zahlungenZeichnen() {
    var zeilen = daten.zahlungen.map(function (z) {
      var bestellung = daten.bestellungen.find(function (b) { return b.id === z.order_id; });
      return '<tr>' +
        '<td>' + TT.escape(TT.datumZeit(z.created_at)) + '</td>' +
        '<td>' + (bestellung ? '#' + TT.escape(bestellung.order_no) : '<span class="muted">—</span>') + '</td>' +
        '<td>' + TT.escape(TT.geld(z.amount, z.currency)) + '</td>' +
        '<td>' + TT.escape(z.payer_email || '—') + '</td>' +
        '<td class="klein">' + TT.escape(z.event_type || '—') + '</td>' +
        '<td class="mono klein">' + TT.escape(z.paypal_capture_id || '—') + '</td>' +
      '</tr>';
    });

    tabelle('t-zahlungen',
      ['Zeitpunkt', 'Bestellung', 'Betrag', 'Zahler', 'Meldung', 'PayPal-Buchung'],
      zeilen, 'Noch keine Zahlungen protokolliert.');
  }

  /* ---- Produkte --------------------------------------------------------

     Preis, Hinweis und Sichtbarkeit ändert admin_produkt_speichern aus
     19-preise-verwalten.sql. Lesen geht direkt (Policy "produkte: admin
     sieht alles" aus 02). Fehlt die Migration noch, gibt es die Spalte
     preis_hinweis nicht — dann lädt die Liste ohne sie, und der Hinweis
     oben sagt, was zu tun ist. */
  var PRODUKT_FEHLER = {
    not_admin: 'Dein Konto hat keine Adminrechte.',
    invalid_price: 'Der Preis muss über 0 und höchstens 999,99 € sein, auf den Cent genau.',
    invalid_hint: 'Der Hinweis darf höchstens 60 Zeichen haben.',
    unknown_product: 'Dieses Produkt gibt es in der Datenbank nicht mehr. Lade die Seite neu.'
  };

  async function ladeProdukte() {
    var spalten = 'slug, name, subtitle, price, currency, license_type, is_download, is_service, active, sort_order';
    var erg = await db.from('products').select(spalten + ', preis_hinweis').order('sort_order', { ascending: true });
    if (!erg.error) return erg;

    console.warn('Produkte mit Hinweis laden:', erg.error);
    document.getElementById('produkt-nicht-bereit').hidden = false;
    return db.from('products').select(spalten).order('sort_order', { ascending: true });
  }

  function produktFehler(erg) {
    console.error('Produkt speichern:', erg.error);
    var text = String(erg.error.message || '');
    if (erg.error.code === 'PGRST202' || /could not find the function/i.test(text)) {
      document.getElementById('produkt-nicht-bereit').hidden = false;
      return 'Diese Funktion ist noch nicht eingerichtet — siehe Hinweis oben.';
    }
    for (var schluessel in PRODUKT_FEHLER) {
      if (text.indexOf(schluessel) >= 0) return PRODUKT_FEHLER[schluessel];
    }
    return 'Das hat nicht geklappt. Sieh in der Konsole nach dem Grund.';
  }

  /** "39,99" oder "39.99" als Zahl; null, wenn es keine ist. */
  function preisLesen(text) {
    var zahl = Number(String(text || '').trim().replace(/\s|€/g, '').replace(',', '.'));
    return isFinite(zahl) && String(text || '').trim() !== '' ? zahl : null;
  }

  function produkteZeichnen() {
    // Was die Website anbietet, oben; die versteckten alten Laufzeiten darunter.
    var sortiert = daten.produkte.slice().sort(function (a, b) {
      return (b.active ? 1 : 0) - (a.active ? 1 : 0) || (a.sort_order || 0) - (b.sort_order || 0);
    });

    var zeilen = sortiert.map(function (p) {
      var verkauft = daten.bestellungen.filter(function (b) {
        return b.product_slug === p.slug && b.payment_status === 'paid';
      }).length;
      var slug = TT.escape(p.slug);
      var preis = Number(p.price).toFixed(2).replace('.', ',');

      return '<tr' + (p.active ? '' : ' class="inaktiv"') + '>' +
        '<td><strong>' + TT.escape(p.name) + '</strong><br>' +
          '<span class="zeile-klein mono">' + slug + '</span></td>' +
        '<td><input type="text" inputmode="decimal" class="tabelle-eingabe preis-eingabe" data-preis-slug="' + slug + '"' +
          ' value="' + TT.escape(preis) + '" aria-label="Preis für ' + TT.escape(p.name) + ' in Euro"> €</td>' +
        '<td><input type="text" class="tabelle-eingabe hinweis-eingabe" maxlength="60" data-hinweis-slug="' + slug + '"' +
          ' value="' + TT.escape(p.preis_hinweis || '') + '" placeholder="kein Hinweis"' +
          ' aria-label="Hinweis unter dem Preis für ' + TT.escape(p.name) + '"></td>' +
        // Gleich neben den Feldern: Rechts außen lag der Knopf in der breiten
        // Tabelle außerhalb des Bildes, und niemand fand ihn.
        '<td class="aktionen">' +
          '<button type="button" class="mini" data-produkt-speichern data-slug="' + slug + '">Speichern</button> ' +
          '<button type="button" class="mini" data-produkt-sichtbar="' + (p.active ? '0' : '1') + '" data-slug="' + slug + '">' +
            (p.active ? 'Verstecken' : 'Anzeigen') + '</button>' +
        '</td>' +
        '<td>' + (p.active ? 'aktiv' : '<span class="muted">versteckt</span>') + '</td>' +
        '<td>' + verkauft + '</td>' +
        '<td>' + (p.license_type
            ? TT.escape(TT.laufzeit(p.license_type))
            : '<span class="muted">keine Lizenz</span>') + '</td>' +
      '</tr>';
    });

    tabelle('t-produkte',
      ['Produkt', 'Preis', 'Hinweis unter dem Preis', '', 'Sichtbar', 'Verkauft', 'Laufzeit'],
      zeilen, 'Keine Produkte hinterlegt.');
  }

  /* Enter in einem der beiden Felder speichert die Zeile, und der Knopf
     leuchtet auf, sobald sich etwas geändert hat — sonst tippt man einen
     Preis ein und hält ihn für gespeichert. */
  document.addEventListener('keydown', function (e) {
    var feld = e.target.closest && e.target.closest('input[data-preis-slug], input[data-hinweis-slug]');
    if (!feld || e.key !== 'Enter') return;
    e.preventDefault();
    var slug = feld.dataset.preisSlug || feld.dataset.hinweisSlug;
    var knopf = document.querySelector('button[data-produkt-speichern][data-slug="' + CSS.escape(slug) + '"]');
    if (knopf) knopf.click();
  });

  document.addEventListener('input', function (e) {
    var feld = e.target.closest && e.target.closest('input[data-preis-slug], input[data-hinweis-slug]');
    if (!feld) return;
    var slug = feld.dataset.preisSlug || feld.dataset.hinweisSlug;
    var knopf = document.querySelector('button[data-produkt-speichern][data-slug="' + CSS.escape(slug) + '"]');
    if (knopf) knopf.classList.add('geaendert');
  });

  document.addEventListener('click', async function (e) {
    var knopf = e.target.closest('button[data-produkt-speichern], button[data-produkt-sichtbar]');
    if (!knopf) return;
    TT.melden('produkt-meldung', '');

    var slug = knopf.dataset.slug;
    var p = daten.produkte.filter(function (x) { return x.slug === slug; })[0];
    if (!p) return;

    var preisFeld = document.querySelector('input[data-preis-slug="' + CSS.escape(slug) + '"]');
    var hinweisFeld = document.querySelector('input[data-hinweis-slug="' + CSS.escape(slug) + '"]');
    var preis = preisLesen(preisFeld && preisFeld.value);
    var hinweis = hinweisFeld ? hinweisFeld.value.trim() : (p.preis_hinweis || '');

    // Ganze Cent: 39.99 * 100 ist in Javascript 3998.9999…, deshalb mit Spielraum.
    if (preis === null || !(preis > 0 && preis <= 999.99) || Math.abs(Math.round(preis * 100) - preis * 100) > 1e-6) {
      if (preisFeld) preisFeld.focus();
      return TT.melden('produkt-meldung', PRODUKT_FEHLER.invalid_price);
    }
    preis = Math.round(preis * 100) / 100;

    var aktiv = knopf.hasAttribute('data-produkt-sichtbar') ? knopf.dataset.produktSichtbar === '1' : null;
    if (aktiv === false && !confirm(p.name + ' verstecken?\n\nDie Website bietet es dann nicht mehr an, ' +
                                    'und die Kasse nimmt es nicht mehr an. Alte Bestellungen bleiben.')) return;

    knopf.disabled = true;
    var erg = await db.rpc('admin_produkt_speichern', {
      p_slug: slug,
      p_preis: preis,
      p_hinweis: hinweis || null,
      p_aktiv: aktiv
    });
    knopf.disabled = false;

    if (erg.error) return TT.melden('produkt-meldung', produktFehler(erg));

    var neu = await ladeProdukte();
    if (!neu.error) daten.produkte = neu.data || [];
    produkteZeichnen();
    TT.melden('produkt-meldung',
      aktiv === false ? p.name + ' ist versteckt.'
        : aktiv === true ? p.name + ' wird wieder angeboten.'
        : p.name + ': ' + TT.geld(preis, p.currency) + (hinweis ? ' mit Hinweis „' + hinweis + '“' : '') +
          ' gespeichert. Gilt ab sofort.', 'ok');
  });

  /* ====================================================================
     Besucher

     Die Zahlen liefert admin_besucher aus 22-besucherzaehlung.sql im
     App-Repository. Gezählt wird ohne Kennung, die Werte sind also ungefähr:
     "Besuche" sind Aufrufe, die von außerhalb der Seite kamen (grob die
     Einstiege), "Seitenaufrufe" zählt jede geöffnete Seite.
     ==================================================================== */
  var besucher = { tage: 30, daten: null };

  var QUELLEN_NAMEN = {
    direkt: 'Direkt oder unbekannt', tiktok: 'TikTok', discord: 'Discord', youtube: 'YouTube',
    instagram: 'Instagram', reddit: 'Reddit', google: 'Google',
    suche: 'Andere Suchmaschinen', andere: 'Andere Seiten'
  };
  var SEITEN_NAMEN = {
    start: 'Startseite', tweaks: 'Liste der Tweaks', ablauf: 'Ablauf der Optimierung',
    sicherheit: 'Sicherheit', 'score-test': 'PC-Score-Test', kaufen: 'Kasse',
    warenkorb: 'Warenkorb', anmelden: 'Anmelden',
    ratgeber: 'Ratgeber (Übersicht)', 'windows-11-gaming-einstellen': 'Ratgeber: Windows 11 fürs Gaming',
    'input-lag-senken': 'Ratgeber: Input Lag senken', 'windows-11-entruempeln': 'Ratgeber: Windows entrümpeln',
    tweak: 'Tweak-Seiten (alle)'
  };

  function zahl(n) { return Number(n || 0).toLocaleString('de-AT'); }

  function anteilBalken(anteil) {
    var prozent = Math.round(anteil * 100);
    return '<span class="besucher-balken"><span style="width:' + prozent + '%"></span></span> ' +
      '<span class="zeile-klein">' + prozent + ' %</span>';
  }

  /** Alle Tage von "von" bis heute (österreichische Zeit), auch die ohne Zahlen. */
  function besucherTageListe(von) {
    var heute = new Date().toLocaleDateString('sv-SE', { timeZone: 'Europe/Vienna' });
    var t = String(von).split('-').map(Number);
    var start = Date.UTC(t[0], t[1] - 1, t[2]);
    var liste = [];
    for (var i = 0; i < 400; i++) {
      var tag = new Date(start + i * 86400000).toISOString().slice(0, 10);
      liste.push(tag);
      if (tag >= heute) break;
    }
    return liste;
  }

  function besucherSummen(zeilen, tageListe) {
    var neu = function () { return { besuche: 0, aufrufe: 0, downloads: 0, interesse: 0, kauf: 0, testFertig: 0 }; };
    var proTag = {};
    var gesamt = neu();
    tageListe.forEach(function (t) { proTag[t] = neu(); });

    zeilen.forEach(function (r) {
      var tag = proTag[String(r.tag)];
      if (!tag) return;
      var n = Number(r.anzahl) || 0;
      var felder = [];
      if (r.ereignis === 'aufruf') { felder.push('aufrufe'); if (!r.intern) felder.push('besuche'); }
      else if (r.ereignis === 'download')    felder.push('downloads');
      else if (r.ereignis === 'kauf_interesse') felder.push('interesse');
      else if (r.ereignis === 'kauf_klick')  felder.push('kauf');
      else if (r.ereignis === 'test_fertig') felder.push('testFertig');
      felder.forEach(function (f) { tag[f] += n; gesamt[f] += n; });
    });
    return { proTag: proTag, gesamt: gesamt };
  }

  async function besucherLaden() {
    TT.melden('besucher-meldung', '');
    var erg = await db.rpc('admin_besucher', { p_tage: besucher.tage });

    if (erg.error) {
      console.error('Besucher laden:', erg.error);
      var text = String(erg.error.message || '');
      if (erg.error.code === 'PGRST202' || /could not find the function/i.test(text)) {
        document.getElementById('besucher-nicht-bereit').hidden = false;
        return;
      }
      return TT.melden('besucher-meldung', text.indexOf('not_admin') >= 0
        ? 'Dein Konto hat keine Adminrechte.'
        : 'Die Zahlen konnten nicht geladen werden. Sieh in der Konsole nach dem Grund.');
    }

    document.getElementById('besucher-nicht-bereit').hidden = true;
    besucher.daten = erg.data || { von: '', tage: [], seiten: [], quellen: [] };
    besucherZeichnen();
  }

  function besucherZeichnen() {
    var d = besucher.daten;
    if (!d) return;

    var tageListe = d.von ? besucherTageListe(d.von) : [];
    var s = besucherSummen(d.tage || [], tageListe);
    var g = s.gesamt;

    var karten = [
      { wert: zahl(g.besuche),     label: 'Besuche' },
      { wert: zahl(g.aufrufe),     label: 'Seitenaufrufe' },
      { wert: zahl(g.downloads),   label: 'Download-Klicks' },
      { wert: zahl(g.interesse),   label: 'Klicks auf „Jetzt kaufen“' },
      { wert: zahl(g.kauf),        label: 'Klicks auf Kaufen' },
      { wert: zahl(g.testFertig),  label: 'Score-Tests fertig' }
    ];
    document.getElementById('besucher-kennzahlen').innerHTML = karten.map(function (k) {
      return '<div class="kennzahl"><span class="wert">' + TT.escape(k.wert) +
        '</span><span class="label">' + TT.escape(k.label) + '</span></div>';
    }).join('');

    var quote = document.getElementById('besucher-quote');
    if (!g.aufrufe) {
      quote.textContent = 'In diesem Zeitraum ist noch nichts gezählt. Ruf deine Seite einmal auf einem ' +
        'Gerät auf, auf dem du die Zählung nicht ausgeschaltet hast.';
    } else if (g.besuche) {
      quote.textContent = 'Auf 100 Besuche kommen ungefähr ' + Math.round(g.downloads / g.besuche * 100) +
        ' Klicks auf Download und ' + Math.round(g.kauf / g.besuche * 100) + ' Klicks auf Kaufen.';
    } else {
      quote.textContent = '';
    }

    var tageZeilen = tageListe.slice().reverse().map(function (tag) {
      var t = s.proTag[tag];
      var datum = new Date(tag + 'T00:00:00Z').toLocaleDateString('de-AT',
        { weekday: 'short', day: '2-digit', month: '2-digit', timeZone: 'UTC' });
      var leer = !t.aufrufe && !t.downloads && !t.interesse && !t.kauf && !t.testFertig;
      return '<tr' + (leer ? ' class="inaktiv"' : '') + '>' +
        '<td>' + TT.escape(datum) + '</td>' +
        '<td>' + zahl(t.besuche) + '</td><td>' + zahl(t.aufrufe) + '</td>' +
        '<td>' + zahl(t.downloads) + '</td><td>' + zahl(t.interesse) + '</td><td>' + zahl(t.kauf) + '</td><td>' + zahl(t.testFertig) + '</td>' +
      '</tr>';
    });
    tabelle('t-besucher-tage',
      ['Tag', 'Besuche', 'Seitenaufrufe', 'Download-Klicks', '„Jetzt kaufen“', 'Klicks auf Kaufen', 'Score-Tests fertig'],
      tageZeilen, 'Keine Tage im Zeitraum.');

    var summe = function (liste) {
      return liste.reduce(function (x, e) { return x + (Number(e.anzahl) || 0); }, 0);
    };
    var zeilenAus = function (liste, feld, namen) {
      var gesamt = summe(liste);
      return liste.map(function (e) {
        return '<tr><td>' + TT.escape(namen[e[feld]] || e[feld]) + '</td><td>' + zahl(e.anzahl) + '</td>' +
          '<td>' + anteilBalken(gesamt ? e.anzahl / gesamt : 0) + '</td></tr>';
      });
    };

    tabelle('t-besucher-quellen', ['Herkunft', 'Besuche', 'Anteil'],
      zeilenAus(d.quellen || [], 'quelle', QUELLEN_NAMEN), 'Noch keine Besuche von außen gezählt.');
    tabelle('t-besucher-seiten', ['Seite', 'Aufrufe', 'Anteil'],
      zeilenAus(d.seiten || [], 'seite', SEITEN_NAMEN), 'Noch keine Aufrufe gezählt.');
  }

  document.getElementById('besucher-zeitraum').addEventListener('click', function (e) {
    var knopf = e.target.closest('button[data-tage]');
    if (!knopf) return;
    besucher.tage = Number(knopf.dataset.tage);
    this.querySelectorAll('button').forEach(function (k) { k.classList.toggle('an', k === knopf); });
    besucherLaden();
  });
})();

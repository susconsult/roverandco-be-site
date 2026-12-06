-- D1-database roverandco-shop (binding SHOP_DB): leden (accounts) en het forum.
-- Uitvoeren na schema-shop.sql. Veilig om opnieuw uit te voeren (IF NOT EXISTS), behalve de ALTER onderaan.

-- Leden. gebruikersnaam en wachtwoord zijn leeg bij een account dat automatisch werd aangemaakt
-- bij een bestelling of inschrijving; die worden ingevuld via de mail "Kies je wachtwoord".
CREATE TABLE IF NOT EXISTS leden (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  email TEXT NOT NULL UNIQUE COLLATE NOCASE,
  gebruikersnaam TEXT UNIQUE COLLATE NOCASE,
  wachtwoord TEXT,
  naam TEXT, telefoon TEXT, woonplaats TEXT, landrover TEXT,
  avatar_id INTEGER,
  aangemaakt TEXT NOT NULL,
  bevestigd_op TEXT,
  auto INTEGER NOT NULL DEFAULT 0,
  geblokkeerd INTEGER NOT NULL DEFAULT 0,
  fout_teller INTEGER NOT NULL DEFAULT 0,
  fout_tot INTEGER NOT NULL DEFAULT 0,
  laatst_gezien TEXT
);
CREATE TABLE IF NOT EXISTS lid_sessies (token_hash TEXT PRIMARY KEY, lid_id INTEGER NOT NULL, verloopt INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS idx_lid_sessies_lid ON lid_sessies(lid_id);
-- Eenmalige links per mail: soort = 'bevestig' (mailadres) of 'wachtwoord' (wachtwoord kiezen/vergeten).
CREATE TABLE IF NOT EXISTS lid_tokens (token_hash TEXT PRIMARY KEY, lid_id INTEGER NOT NULL, soort TEXT NOT NULL, verloopt INTEGER NOT NULL, aangemaakt INTEGER NOT NULL DEFAULT 0);
CREATE INDEX IF NOT EXISTS idx_lid_tokens_lid ON lid_tokens(lid_id, soort);

-- Forum
CREATE TABLE IF NOT EXISTS forum_categorieen (
  id INTEGER PRIMARY KEY AUTOINCREMENT, slug TEXT NOT NULL UNIQUE, groep TEXT NOT NULL,
  naam TEXT NOT NULL, omschrijving TEXT, icoon TEXT, volgorde INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS forum_topics (
  id INTEGER PRIMARY KEY AUTOINCREMENT, categorie_id INTEGER NOT NULL, titel TEXT NOT NULL, lid_id INTEGER NOT NULL,
  aangemaakt TEXT NOT NULL, laatste_op TEXT NOT NULL, laatste_lid_id INTEGER, berichten INTEGER NOT NULL DEFAULT 0,
  vast INTEGER NOT NULL DEFAULT 0, gesloten INTEGER NOT NULL DEFAULT 0, verwijderd INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_topics_cat ON forum_topics(categorie_id, verwijderd, vast, laatste_op);
CREATE TABLE IF NOT EXISTS forum_berichten (
  id INTEGER PRIMARY KEY AUTOINCREMENT, topic_id INTEGER NOT NULL, lid_id INTEGER NOT NULL, tekst TEXT NOT NULL,
  aangemaakt TEXT NOT NULL, bewerkt_op TEXT, verwijderd INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_berichten_topic ON forum_berichten(topic_id, id);
CREATE INDEX IF NOT EXISTS idx_berichten_lid ON forum_berichten(lid_id, aangemaakt);
-- Foto's (verkleind in de browser, max ~1,5 MB) voor berichten en avatars.
CREATE TABLE IF NOT EXISTS forum_fotos (id INTEGER PRIMARY KEY AUTOINCREMENT, lid_id INTEGER NOT NULL, type TEXT NOT NULL, data BLOB NOT NULL, grootte INTEGER NOT NULL, aangemaakt TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS idx_fotos_lid ON forum_fotos(lid_id, aangemaakt);
CREATE TABLE IF NOT EXISTS forum_gelezen (lid_id INTEGER NOT NULL, topic_id INTEGER NOT NULL, op TEXT NOT NULL, PRIMARY KEY (lid_id, topic_id));
CREATE TABLE IF NOT EXISTS forum_meldingen (id INTEGER PRIMARY KEY AUTOINCREMENT, bericht_id INTEGER NOT NULL, lid_id INTEGER, ip_hash TEXT, reden TEXT, aangemaakt TEXT NOT NULL, afgehandeld INTEGER NOT NULL DEFAULT 0, wagen_id INTEGER);

INSERT OR IGNORE INTO forum_categorieen (slug, groep, naam, omschrijving, icoon, volgorde) VALUES
 ('series', 'Techniek', 'Series I, II en III', 'Herstellen, onderdelen en vragen over de Series', 'tool', 10),
 ('defender', 'Techniek', 'Defender 90, 110 en 130', 'Tdi, Td5, Puma en alles daartussen', 'tool', 20),
 ('discovery-range-rover', 'Techniek', 'Discovery en Range Rover', 'Classic, P38, Disco 1 tot 4 en verder', 'tool', 30),
 ('elektriciteit-ombouw', 'Techniek', 'Elektriciteit en ombouw', 'Bedrading, verlichting, lieren, daktenten en inbouw', 'bolt', 40),
 ('ritten', 'Club', 'Ritten en activiteiten', 'Afspreken, carpoolen en verslagen van ritten', 'calendar', 50),
 ('te-koop', 'Club', 'Te koop / gezocht', 'Onderdelen, wagens en materiaal', 'tag', 60),
 ('cafe', 'Club', 'Café', 'Over alles en niks', 'message', 70);

-- Bestellingen en inschrijvingen koppelen aan een lid (eenmalig uitvoeren).
ALTER TABLE registraties ADD COLUMN lid_id INTEGER;
CREATE INDEX IF NOT EXISTS idx_reg_lid ON registraties(lid_id);

-- ---- Uitbreiding 17 nov 2026: garage, likes, volgen, hashtags, meldingen, samen rijden ----
-- Garage: de Land Rovers van een lid (zoveel als je wil, niets verplicht).
CREATE TABLE IF NOT EXISTS lid_wagens (id INTEGER PRIMARY KEY AUTOINCREMENT, lid_id INTEGER NOT NULL, naam TEXT, type TEXT NOT NULL, bouwjaar INTEGER, foto_id INTEGER, omschrijving TEXT, volgorde INTEGER NOT NULL DEFAULT 0, aangemaakt TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS idx_wagens_lid ON lid_wagens(lid_id, volgorde);
CREATE TABLE IF NOT EXISTS forum_likes (bericht_id INTEGER NOT NULL, lid_id INTEGER NOT NULL, aangemaakt TEXT NOT NULL, PRIMARY KEY (bericht_id, lid_id));
-- Volgen: soort = 'cat' (sleutel = slug), 'topic' (sleutel = id), 'tag' (sleutel = hashtag zonder #, kleine letters).
CREATE TABLE IF NOT EXISTS forum_volgen (lid_id INTEGER NOT NULL, soort TEXT NOT NULL, sleutel TEXT NOT NULL, aangemaakt TEXT NOT NULL, PRIMARY KEY (lid_id, soort, sleutel));
CREATE INDEX IF NOT EXISTS idx_volgen_sleutel ON forum_volgen(soort, sleutel);
CREATE TABLE IF NOT EXISTS forum_tags (bericht_id INTEGER NOT NULL, topic_id INTEGER NOT NULL, tag TEXT NOT NULL, PRIMARY KEY (bericht_id, tag));
CREATE INDEX IF NOT EXISTS idx_tags_tag ON forum_tags(tag, topic_id);
-- Meldingen (het belletje bij je account).
CREATE TABLE IF NOT EXISTS lid_meldingen (id INTEGER PRIMARY KEY AUTOINCREMENT, lid_id INTEGER NOT NULL, tekst TEXT NOT NULL, link TEXT NOT NULL, gelezen INTEGER NOT NULL DEFAULT 0, aangemaakt TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS idx_meldingen_lid ON lid_meldingen(lid_id, gelezen, id);
-- Samen rijden: datum en vertrekplaats bij een topic (eenmalig uitvoeren).
ALTER TABLE forum_topics ADD COLUMN rit_datum TEXT;
ALTER TABLE forum_topics ADD COLUMN rit_plaats TEXT;
INSERT OR IGNORE INTO forum_categorieen (slug, groep, naam, omschrijving, icoon, volgorde) VALUES
 ('samen-rijden', 'Club', 'Samen rijden', 'Zin om samen een roadbook of rit te rijden? Spreek hier af', 'route', 45),
 ('vakantiekiekjes', 'Club', 'Vakantiekiekjes', 'Je mooiste foto''s van onderweg', 'camera', 55);

CREATE TABLE IF NOT EXISTS lid_log (id INTEGER PRIMARY KEY AUTOINCREMENT, lid_id INTEGER NOT NULL, soort TEXT NOT NULL, tekst TEXT NOT NULL, link TEXT, aangemaakt TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS lid_log_lid ON lid_log (lid_id, aangemaakt);
CREATE INDEX IF NOT EXISTS lid_log_tijd ON lid_log (aangemaakt);
ALTER TABLE leden ADD COLUMN verwijderd_op TEXT;

CREATE TABLE IF NOT EXISTS cb_kanalen (nr INTEGER PRIMARY KEY, naam TEXT NOT NULL, omschrijving TEXT, lid_id INTEGER, vast INTEGER NOT NULL DEFAULT 0, aangemaakt TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS cb_berichten (id INTEGER PRIMARY KEY AUTOINCREMENT, nr INTEGER NOT NULL, lid_id INTEGER NOT NULL, tekst TEXT NOT NULL, aangemaakt TEXT NOT NULL, verwijderd INTEGER NOT NULL DEFAULT 0);
CREATE INDEX IF NOT EXISTS cb_berichten_nr ON cb_berichten (nr, id);
CREATE INDEX IF NOT EXISTS cb_berichten_tijd ON cb_berichten (aangemaakt);
CREATE TABLE IF NOT EXISTS cb_gelezen (lid_id INTEGER NOT NULL, nr INTEGER NOT NULL, laatste_id INTEGER NOT NULL, PRIMARY KEY (lid_id, nr));
ALTER TABLE leden ADD COLUMN laatst_cb TEXT;
CREATE TABLE IF NOT EXISTS cb_audio (id INTEGER PRIMARY KEY AUTOINCREMENT, lid_id INTEGER NOT NULL, type TEXT NOT NULL, data BLOB NOT NULL, aangemaakt TEXT NOT NULL);
ALTER TABLE cb_berichten ADD COLUMN audio_id INTEGER;
ALTER TABLE cb_berichten ADD COLUMN duur INTEGER;
ALTER TABLE forum_meldingen ADD COLUMN cb_id INTEGER;
CREATE TABLE IF NOT EXISTS lid_bewaard (lid_id INTEGER NOT NULL, soort TEXT NOT NULL, sleutel TEXT NOT NULL, aangemaakt TEXT NOT NULL, PRIMARY KEY (lid_id, soort, sleutel));
CREATE TABLE IF NOT EXISTS cb_reacties (bericht_id INTEGER NOT NULL, lid_id INTEGER NOT NULL, soort TEXT NOT NULL, aangemaakt TEXT NOT NULL, PRIMARY KEY (bericht_id, lid_id, soort));
ALTER TABLE forum_berichten ADD COLUMN parent_id INTEGER;
ALTER TABLE leden ADD COLUMN straat TEXT;
ALTER TABLE leden ADD COLUMN postcode TEXT;
ALTER TABLE leden ADD COLUMN gemeente TEXT;
ALTER TABLE leden ADD COLUMN land TEXT;

-- Tickets en kassa (18 nov 2026)
ALTER TABLE registraties ADD COLUMN ticket TEXT;          -- willekeurige code in de QR (RCT-<code>)
ALTER TABLE registraties ADD COLUMN gescand_op TEXT;      -- moment van scannen aan de ingang
ALTER TABLE registraties ADD COLUMN gescand_door INTEGER; -- lid (kassa) dat scande
CREATE UNIQUE INDEX IF NOT EXISTS idx_reg_ticket ON registraties(ticket);
ALTER TABLE leden ADD COLUMN kassa INTEGER NOT NULL DEFAULT 0; -- mag tickets scannen op /scan (naam kolom bleef kassa)

-- nov 2026: minimumleeftijd 16, geboortedatum bij registreren
ALTER TABLE leden ADD COLUMN geboortedatum TEXT;

-- nov 2026: Ecwid-import (marketing-toestemming uit Ecwid, bron = 'ecwid')
ALTER TABLE leden ADD COLUMN marketing INTEGER;
ALTER TABLE leden ADD COLUMN bron TEXT;

-- nov 2026: 'Bekijk als' vanuit /beheer (sessie gemarkeerd met het beheer-e-mailadres; alleen lezen)
ALTER TABLE lid_sessies ADD COLUMN als_door TEXT;

-- Wachtrij voor eenmalige mails (overstap Ecwid): één rij per ontvanger per campagne, nooit twee keer.
CREATE TABLE IF NOT EXISTS mail_wachtrij (id INTEGER PRIMARY KEY, campagne TEXT NOT NULL, sleutel TEXT NOT NULL, lid_id INTEGER, email TEXT NOT NULL, naam TEXT, status TEXT NOT NULL DEFAULT 'wacht', verzonden_op TEXT, resend_id TEXT, fout TEXT, UNIQUE(campagne, sleutel));

-- Hartjes onder blogartikels: één per browser (bezoeker = cookie rc_bz), lid_id als die ingelogd was.
CREATE TABLE IF NOT EXISTS blog_likes (slug TEXT NOT NULL, bezoeker TEXT NOT NULL, lid_id INTEGER, ip_hash TEXT, aangemaakt TEXT NOT NULL, PRIMARY KEY (slug, bezoeker));
CREATE INDEX IF NOT EXISTS blog_likes_ip ON blog_likes (ip_hash, aangemaakt);

-- Wolf Workwear: opvolging van webshopbestellingen (22 nov 2026). Wordt ook automatisch aangemaakt door wolf.js.
CREATE TABLE IF NOT EXISTS wolf_opvolging (nummer TEXT PRIMARY KEY, token TEXT NOT NULL UNIQUE, gestuurd_op TEXT NOT NULL,
  herinnerd_op TEXT, herinneringen INTEGER NOT NULL DEFAULT 0, geescaleerd_op TEXT, status TEXT NOT NULL DEFAULT 'open',
  vervoerder TEXT, tt TEXT, klaar_op TEXT);

-- Zoekertjes (te koop / gezocht, src/lib/zoekertjes.js; wordt ook automatisch aangemaakt). status: actief, verkocht, gevonden, weg.
CREATE TABLE IF NOT EXISTS zoekertjes (id INTEGER PRIMARY KEY AUTOINCREMENT, lid_id INTEGER NOT NULL, soort TEXT NOT NULL, titel TEXT NOT NULL,
  prijs INTEGER, prijs_soort TEXT NOT NULL DEFAULT 'vast', categorie TEXT NOT NULL, model TEXT, postcode TEXT, land TEXT, plaats TEXT, lat REAL, lon REAL, tekst TEXT,
  fotos TEXT NOT NULL DEFAULT '[]', telefoon TEXT, toon_tel INTEGER NOT NULL DEFAULT 0, toon_mail INTEGER NOT NULL DEFAULT 0, status TEXT NOT NULL DEFAULT 'actief',
  bekeken INTEGER NOT NULL DEFAULT 0, aangemaakt TEXT NOT NULL, bijgewerkt TEXT, afgesloten_op TEXT);
CREATE INDEX IF NOT EXISTS idx_zoekertjes_status ON zoekertjes(status, aangemaakt);

-- NATO-training op CB-kanaal 40 (26 nov 2026). Wordt ook vanzelf aangemaakt door src/lib/cb-training.js.
CREATE TABLE IF NOT EXISTS nato_score (lid_id INTEGER PRIMARY KEY, xp INTEGER NOT NULL DEFAULT 0, reeks INTEGER NOT NULL DEFAULT 0, langste INTEGER NOT NULL DEFAULT 0, laatste_dag TEXT, sessies INTEGER NOT NULL DEFAULT 0, juist INTEGER NOT NULL DEFAULT 0, totaal INTEGER NOT NULL DEFAULT 0, bijgewerkt TEXT);
CREATE TABLE IF NOT EXISTS nato_dagen (lid_id INTEGER NOT NULL, dag TEXT NOT NULL, xp INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (lid_id, dag));

-- /beheer/mails: mails die Pieter zelf opstelt (src/lib/mails-bouw.js maakt de tabel ook zelf aan).
-- Ontvangers staan in mail_wachtrij met campagne 'mail' en sleutel '<mail-id>|<e-mail>'.
CREATE TABLE IF NOT EXISTS mails (id INTEGER PRIMARY KEY, status TEXT NOT NULL DEFAULT 'concept', soort TEXT NOT NULL DEFAULT 'info',
  doel TEXT NOT NULL DEFAULT '', data TEXT NOT NULL DEFAULT '{}', gepland_op TEXT, aangemaakt TEXT NOT NULL, bijgewerkt TEXT, door TEXT, verstuurd_op TEXT);

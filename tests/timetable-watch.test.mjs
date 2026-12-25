// The rules of scripts/timetable-watch.mjs (no network).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { visibleText, linePaths, readPage, diff, decide, readSite, HOME, LINES } from '../scripts/timetable-watch.mjs';

const P = '/grammes/xeimerina/607-voynteni-balas';
const page = (...lines) => ({ lines, title: '607 Βούντενη' });
const html = (body, title = 'Γραμμές') => `<html><title>${title} - Αστικές Συγκοινωνίες Πατρών</title>${body}</html>`;
const start = (pages) => decide({}, pages, [P], '2026-12-25').state;

test('visible text leaves out scripts, styles and the tables hidden in comments', () => {
  assert.deepEqual(visibleText('<style>a{}</style><!-- {"t":"06:00"} --><script>x</script><td>07:00</td><td> Α&amp;Β&nbsp;&#x3b1; </td>'), ['07:00', 'Α&Β α']);
});

test('the bot check, errors and half pages count as not read', () => {
  assert.equal(readPage(200, html('<h1>One moment, please...</h1>')), null);
  assert.equal(readPage(503, html('x')), null);
  assert.equal(readPage(200, '<html><title>Γραμμές - Αστικές Συγκοινωνίες Πατρών</title><p>'), null);
  assert.ok(readPage(200, html('x')));
});

test('diff counts repeated times and notices a new order', () => {
  assert.deepEqual(diff(['07:00', '07:00'], ['07:00', '08:00']), { added: ['08:00'], removed: ['07:00'], moved: false });
  assert.equal(diff(['a', 'b'], ['b', 'a']).moved, true);
  assert.equal(diff(['a'], ['a']), null);
});

test('first run only says it started; a day without change is silent', () => {
  const r = decide({}, { [HOME]: page('α'), [P]: null }, [P], '2026-12-25');
  assert.match(r.text, /ξεκινά από σήμερα. Διάβασα 1 από 2/);
  assert.equal(decide(start({ [P]: page('07:00') }), { [P]: page('07:00') }, [P], '2026-12-26').text, null);
});

test('a change says what came in and out, once for the same line on many pages, and cannot ping Slack', () => {
  const s = start({ [HOME]: page('1,30 €'), [P]: page('1,30 €', '07:00') });
  const { text } = decide(s, { [HOME]: page('1,50 €', '<!channel>'), [P]: page('1,50 €', '07:10') }, [P], '2026-12-26');
  assert.equal(text.split('1,50 €').length, 2);
  assert.match(text, /607 Βούντενη>\n {3}Μπήκαν: 07:10\n {3}Βγήκαν: 07:00/);
  assert.ok(text.includes('&lt;!channel&gt;'));
  assert.match(text, /Η εφαρμογή δεν άλλαξε/);
});

test('an unread page is reported on day 2 and then weekly, and is compared with the last text it had', () => {
  let s = start({ [HOME]: page('α'), [P]: page('07:00') });
  const said = [];
  for (let d = 1; d <= 10; d++) {
    const r = decide(s, { [HOME]: page('α'), [P]: null }, [P], `d${d}`);
    if (r.text) { said.push(d); assert.match(r.text, /Δεν μπόρεσα να διαβάσω, δες το εσύ/); }
    s = r.state;
  }
  assert.deepEqual(said, [2, 9]);
  assert.match(decide(s, { [HOME]: page('α'), [P]: page('08:00') }, [P], 'd11').text, /Μπήκαν: 08:00/);
});

test('when nothing can be read it says so on the first day, then weekly', () => {
  let s = start({ [HOME]: page('α'), [P]: page('07:00') });
  const said = [];
  for (let d = 1; d <= 9; d++) {
    const r = decide(s, { [HOME]: null, [P]: null }, null, `d${d}`);
    if (r.text) said.push(d);
    s = r.state;
  }
  assert.deepEqual(said, [1, 8]);
});

test('line pages that appear or disappear are reported; an unread list drops nothing', () => {
  const s = start({ [HOME]: page('α'), [P]: page('07:00') });
  assert.match(decide(s, { [HOME]: page('α') }, ['/grammes/x/1'], 'd').text, /Έφυγε από τη λίστα: 607/);
  assert.ok(decide(s, { [HOME]: page('α') }, null, 'd').state.pages[P]);
  assert.match(decide(s, { [HOME]: page('α'), [P]: page('07:00'), '/grammes/x/1': page('x') }, [P], 'd').text, /Νέα σελίδα γραμμής/);
});

test('readSite asks each page once and stops after 3 blocks in a row', async () => {
  const list = html(['a', 'b', 'c', 'd', 'a'].map((x) => `<a href="/grammes/x/${x}">${x}</a>`).join(''));
  assert.deepEqual(linePaths(list), ['/grammes/x/a', '/grammes/x/b', '/grammes/x/c', '/grammes/x/d']);
  const asked = [];
  const { pages } = await readSite({}, async (p) => { asked.push(p); return p === LINES ? list : p === HOME ? html('α') : null; }, () => {});
  assert.deepEqual(asked, [HOME, LINES, '/grammes/x/a', '/grammes/x/b', '/grammes/x/c']);
  assert.equal(pages['/grammes/x/d'], null);
  assert.equal(Object.keys(pages).length, 6);
  // Next day: the page that was read goes first, before the blocked ones.
  asked.length = 0;
  await readSite({ pages: { '/grammes/x/a': { missed: 1 }, '/grammes/x/b': { missed: 1 }, '/grammes/x/c': { missed: 1 }, '/grammes/x/d': { missed: 0 } } }, async (p) => { asked.push(p); return p === LINES ? list : html('α'); }, () => {});
  assert.equal(asked[2], '/grammes/x/d');
});

// tests/collect-arxiv.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { collectArxiv } from '../scripts/collect.mjs';
import { shapeHttpError } from '../scripts/lib/net.mjs';

const rows = [{ kind: 'arxiv-category', target: 'cs.CV', domain: 'computer-vision', note: '' }];
const ctx = {
  since: '2026-09-16T00:00:00Z', until: '2026-09-23T00:00:00Z', timeout: 5000,
  settings: { user_agent: 'tech-radar/1.0', arxiv_max_results: 40, arxiv_basis_days: 7, title_max_chars: 200, summary_max_chars: 400, error_snippet_max_chars: 200 },
  net: {
    fetchText: async (url) => {
      assert.match(url, new RegExp(
        'export\\.arxiv\\.org/api/query\\?search_query=cat%3Acs\\.CV'
        + '&sortBy=submittedDate&sortOrder=descending&max_results='
        + ctx.settings.arxiv_max_results,
      ));
      return [
        '<feed><entry><title>Depth Anything 3</title>',
        '<link rel="alternate" href="http://arxiv.org/abs/2609.01234v1"/>',
        '<published>2026-09-20T01:00:00Z</published>',
        '<summary>  We present a\n monocular depth model.  </summary></entry></feed>',
      ].join('');
    },
  },
};

test('collectArxiv maps entries to unreviewed preprint candidates', async () => {
  const { candidates, notices } = await collectArxiv(rows, ctx);
  assert.deepEqual(notices, []);
  assert.equal(candidates[0].tierHint, 'preprint');
  assert.equal(candidates[0].title, 'Depth Anything 3');
  assert.equal(candidates[0].url, 'http://arxiv.org/abs/2609.01234v1');
  assert.equal(candidates[0].summary, 'We present a monocular depth model.');
  assert.equal(candidates[0].domain, 'computer-vision');
});

// F2: with the transport raising on HTTP 4xx/5xx (net.mjs strips curl's -w status
// line and raises the shaped error itself), a
// missing listing must surface as a notice, not as an empty, silent result.
test('collectArxiv turns an HTTP 404 into a notice instead of a silent skip', async () => {
  const missing = {
    ...ctx,
    net: {
      fetchText: async (url) => {
        throw shapeHttpError(404, Buffer.from('<html><body><h1>Not Found</h1></body></html>'), url, 200);
      },
    },
  };
  const { candidates, notices } = await collectArxiv(rows, missing);
  assert.deepEqual(candidates, []);
  assert.equal(notices.length, 1);
  assert.match(notices[0], /^arxiv cs\.CV: HTTP 404 for https:\/\/export\.arxiv\.org\/api\/query$/,
    'the notice names the status and the redacted request: ' + notices[0]);
  assert.equal(notices[0].includes('Not Found'), false,
    'the upstream body reached the notice: ' + notices[0]);
});

// Regression test: a listing that hits arxiv_max_results is not a complete one, and
// the run has to say so or the window looks enforced when it is not.
test('a listing that hits the cap says so, and an uncapped one stays quiet', async () => {
  const entries = (n) => Array.from({ length: n }, (_, i) => '<entry><title>Paper ' + i + '</title>'
    + '<link rel="alternate" href="http://arxiv.org/abs/2609.' + (10000 + i) + 'v1"/>'
    + '<published>2026-09-20T01:00:00Z</published><summary>s</summary></entry>').join('');
  const net = { fetchText: async () => '<feed>' + entries(2) + '</feed>' };
  const capped = await collectArxiv(rows, { ...ctx, settings: { ...ctx.settings, arxiv_max_results: 2 }, net });
  assert.equal(capped.notices.length, 1);
  assert.match(capped.notices[0], /^arxiv cs\.CV: listing capped at 2 entries/);
  const roomy = await collectArxiv(rows, { ...ctx, settings: { ...ctx.settings, arxiv_max_results: 5 }, net });
  assert.deepEqual(roomy.notices, []);
  assert.equal(roomy.candidates.length, 2, 'the entries themselves are unchanged');
});

// Regression test: arxiv_max_results was a per-listing constant, so a 14-day or 21-day
// window got the same 40-entry page (about one week of a busy stream) and silently lost
// most of the window. The request scales with the window, and a capped notice says the
// date range the returned page actually covered instead of only that items may be missing.
test('the arXiv request scales with the window and a capped notice states the range covered', async () => {
  let requested = null;
  const entries = [
    '<entry><title>Older paper</title><link rel="alternate" href="http://arxiv.org/abs/2609.10000v1"/>'
      + '<published>2026-09-12T01:00:00Z</published><summary>s</summary></entry>',
    '<entry><title>Newer paper</title><link rel="alternate" href="http://arxiv.org/abs/2609.10001v1"/>'
      + '<published>2026-09-20T01:00:00Z</published><summary>s</summary></entry>',
  ].join('');
  const net = {
    fetchText: async (url) => {
      requested = new URL(url).searchParams.get('max_results');
      return '<feed>' + entries + '</feed>';
    },
  };
  const fourteenDays = {
    ...ctx,
    since: '2026-09-09T00:00:00Z',
    until: '2026-09-23T00:00:00Z',
    settings: { ...ctx.settings, arxiv_max_results: 1 },
    net,
  };
  const { notices } = await collectArxiv(rows, fourteenDays);
  assert.equal(requested, '2', 'a two-week window asks for twice the configured weekly cap');
  assert.equal(notices.length, 1);
  assert.match(notices[0], /^arxiv cs\.CV: listing capped at 2 entries/);
  assert.match(notices[0], /page covers 2026-09-12 to 2026-09-20/, 'the notice states the date range the page covered');
  assert.match(notices[0], /older items inside the window may be missing/);
});

test('the arXiv request rounds a fractional window up without dropping below the configured base', async () => {
  const requested = [];
  const net = {
    fetchText: async (url) => {
      requested.push(Number(new URL(url).searchParams.get('max_results')));
      return '<feed></feed>';
    },
  };
  const tenDays = {
    ...ctx,
    since: '2026-09-13T00:00:00Z',
    until: '2026-09-23T00:00:00Z',
    net,
  };
  await collectArxiv(rows, tenDays);
  assert.equal(requested[0], 58, 'ceil(40 x 10 / 7) = 58');
  const twoDays = { ...ctx, since: '2026-09-21T00:00:00Z', until: '2026-09-23T00:00:00Z', net };
  await collectArxiv(rows, twoDays);
  assert.equal(requested[1], 40, 'a short window never asks for fewer than the configured base');
});

test('a capped arXiv listing whose entries carry no dates keeps the plain missing warning', async () => {
  const undated = '<entry><title>No date</title><link rel="alternate" href="http://arxiv.org/abs/2609.10000v1"/><summary>s</summary></entry>';
  const net = { fetchText: async () => '<feed>' + undated + '</feed>' };
  const { notices } = await collectArxiv(rows, {
    ...ctx,
    settings: { ...ctx.settings, arxiv_max_results: 1 },
    net,
  });
  assert.equal(notices.length, 1);
  assert.match(notices[0], /^arxiv cs\.CV: listing capped at 1 entry; older items inside the window may be missing$/);
});

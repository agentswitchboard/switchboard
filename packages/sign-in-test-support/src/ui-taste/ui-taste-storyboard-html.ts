import {
	journeyRoutes,
	type JourneyResult,
	type UiTasteReport,
} from '#sign-in-test-support/ui-taste/ui-taste-contracts';

function escapeHtml(value: string): string {
	return value
		.replaceAll('&', '&amp;')
		.replaceAll('<', '&lt;')
		.replaceAll('>', '&gt;')
		.replaceAll('"', '&quot;')
		.replaceAll("'", '&#39;');
}
function metric(value: number | null, unit = ''): string {
	return value === null ? 'Unobserved' : `${String(Number(value.toFixed(5)))}${unit}`;
}
function renderJourney(row: JourneyResult, index: number): string {
	const {
		framePacing: frames,
		compactTouchTargets: targets,
		webFontLoaded: fonts,
		mobileChromeDensity: density,
	} = row;
	const title = escapeHtml(
		`${journeyRoutes[row.journey]} · ${row.engine} · ${row.viewportProfile}`,
	);
	const strip = row.screenshots
		.map(
			({ beat, file }) =>
				`<figure><a href="${escapeHtml(file)}"><img loading="lazy" alt="${title} · ${escapeHtml(beat)}" src="${escapeHtml(file)}"></a><figcaption>${escapeHtml(beat)}</figcaption></figure>`,
		)
		.join('');
	const scroll =
		row.scrollChainingNote ??
		(!row.scrollable ? 'No scroll range' : row.scrollChainingTrapped ? 'Trapped' : 'Moved');
	return `<section id="row-${String(index)}">
<h2><span class="${row.verdict}">${row.verdict}</span> ${title}</h2>
<p>${metric(row.viewport.width)} × ${metric(row.viewport.height)} · ${frames.cpuThrottleRate === 4 ? '4× CPU slowdown' : 'Native speed'} · ${row.scrollMechanism} · ${escapeHtml(scroll)}</p>
${row.failures.length ? `<p class="FAIL">Failed checks · ${escapeHtml(row.failures.join(', '))}</p>` : ''}
<div class="strip">${strip}</div>
<div class="metrics"><table><thead><tr><th>Load CLS</th><th>Interaction CLS</th><th>Frame p95</th><th>FPS</th><th>Frames &gt;32 ms</th><th>Overflow</th><th>Header drift</th><th>Tab gap</th><th>Compact targets</th></tr></thead>
<tbody><tr><td class="${row.clsNeedsImprovement ? 'warn' : ''}">${metric(row.pageLoadCls)}${row.clsNeedsImprovement ? ' · Needs improvement' : ''}</td><td>${metric(row.interactionCls)}</td><td>${metric(frames.p95FrameMs, ' ms')}</td><td>${metric(frames.effectiveFps)}</td><td>${metric(frames.droppedFramesOver32Ms)}</td><td>${metric(row.horizontalOverflowPx, ' px')}</td><td>${metric(row.stickyHeaderOcclusionPx, ' px')}</td><td>${metric(row.deadVoidGapPx, ' px')}</td><td>${metric(targets.count)}</td></tr></tbody></table></div>
<p class="${fonts.interLoaded ? '' : 'FAIL'}">Inter ${fonts.interLoaded ? 'loaded' : 'missing'} · JetBrains Mono ${fonts.jetbrainsMonoLoaded ? 'loaded' : 'unloaded'} · Loaded families · ${escapeHtml(fonts.loadedFamilies.join(', ') || 'None')}</p>
${row.turnstileOverhangPx === null ? '' : `<p class="${row.failures.includes('turnstileOverhangPx') ? 'FAIL' : ''}">Turnstile overhang · ${metric(row.turnstileOverhangPx, ' px')}</p>`}
${density ? `<p class="${density.firstContentTopPx === null || (density.chromeRatio ?? 0) > 0.4 || density.orphanActionRows > 0 ? 'warn' : ''}">First content · ${metric(density.firstContentTopPx, ' px')} of ${metric(density.viewportHeightPx, ' px')} · Chrome ratio · ${metric(density.chromeRatio)} · Orphan action rows · ${metric(density.orphanActionRows)}</p>` : ''}
<p>Copy flags · ${escapeHtml(row.copySlopFlags.join(', ') || 'None')}</p>
${targets.count ? `<details><summary>Compact touch targets · ${metric(targets.count)}</summary><p>All flagged labels · ${escapeHtml(targets.flaggedLabels.join(', '))}</p><ul>${targets.sample.map((target) => `<li>${escapeHtml(target.label)} · ${metric(target.width)} × ${metric(target.height)} px effective · ${metric(target.visualWidth)} × ${metric(target.visualHeight)} px visual · ${metric(target.hitTestMisses)} misses</li>`).join('')}</ul></details>` : ''}
</section>`;
}

export function renderStoryboardContactSheetHtml(report: UiTasteReport): string {
	return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src 'self' file:; style-src 'unsafe-inline'">
<title>Switchboard · UI storyboard</title>
<style>
:root{color-scheme:dark;background:#101317;color:#edf0f4;font:15px/1.5 system-ui,sans-serif}
body{max-width:1680px;margin:auto;padding:clamp(16px,3vw,60px)}h1,h2{line-height:1.25;letter-spacing:-.025em}
h1{font-size:clamp(28px,4vw,48px);margin:.35em 0}h2{font-size:22px;margin:0}p,figcaption,th{color:#b5bfcd}
header p{max-width:85ch}a,summary{color:#98c5ff}summary{cursor:pointer}
section{padding:32px 0;border-top:1px solid #39404c}header{margin-bottom:36px}
.PASS{color:#7ce1b4}.FAIL{color:#ff9595}.warn{color:#ffd38c}
.strip{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:14px;margin:24px 0}figure{margin:0}
img{width:100%;height:auto;outline:1px solid #39404c}figcaption{font-size:14px}
.metrics{overflow:auto}table{border-collapse:collapse;text-align:left;width:100%;font-variant-numeric:tabular-nums}
th,td{white-space:nowrap;padding:8px 16px 8px 0;border-bottom:1px solid #303744}th{font-weight:500}
@media(max-width:850px){.strip{grid-template-columns:repeat(2,minmax(0,1fr))}}
</style></head><body>
<header><a href="ui-taste-report.json">Private evidence · JSON</a>
<h1>Switchboard storyboard · <span class="${report.verdict}">${report.verdict}</span></h1>
<p>${metric(report.journeys.length)} journeys on local ${escapeHtml(report.host)}. Open a frame at full resolution to inspect the transition. A passing measurement still needs visual review.</p>
<p>WebKit iPhone 15 Pro emulation covers local layout. Physical iOS Safari, collapsing browser chrome, keyboard animation and hosted edge behavior remain unverified. Mobile WebKit uses programmatic scrolling and cannot observe touch scroll traps. Unsupported layout shifts are unobserved.</p>
</header><main>${report.journeys.map(renderJourney).join('')}</main></body></html>`;
}

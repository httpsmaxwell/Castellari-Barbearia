// Run with Playwright installed: node --test tests/booking-flow.cjs
// Firebase is replaced only in these isolated browser contexts. No production writes.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { chromium } = require('playwright');
const { createServer } = require('node:http');
const { readFile } = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');

let browser, server, origin;
before(async () => {
  const allowed = new Set(['index.html', 'planos.html', 'agendar.html', 'equipe.html', 'servicos.html', 'conta.html', 'admin.html', 'admin.js', 'admin.css', 'castellari.css', 'castellari-vitrine.css', 'castellari.js', 'castellari-data.js', 'favicon.svg', 'img/marca/castellari-horizontal.svg', 'img/marca/castellari-simbolo.svg']);
  server = createServer(async (req, res) => {
    const file = new URL(req.url, 'http://localhost').pathname.slice(1);
    if (!allowed.has(file) && !/^img\/equipe\/[a-z0-9-]+\.jpg$/.test(file)) { res.writeHead(404).end(); return; }
    const type = file.endsWith('.js') ? 'text/javascript' : file.endsWith('.css') ? 'text/css' : file.endsWith('.jpg') ? 'image/jpeg' : file.endsWith('.svg') ? 'image/svg+xml' : 'text/html';
    try {
      res.writeHead(200, { 'Content-Type': type + '; charset=utf-8' });
      res.end(await readFile(path.join(__dirname, '..', file)));
    } catch (_) { res.end(); }
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  origin = 'http://127.0.0.1:' + server.address().port;
  browser = await chromium.launch({ channel: process.env.BROWSER_CHANNEL || 'chrome', headless: true });
});
after(async () => {
  await browser?.close();
  if (server) await new Promise(resolve => server.close(resolve));
});

const firebaseFixture = `
  const fixture = window.bookingTest;
  const user = { uid: 'test-user', displayName: 'Cliente Teste', email: 'cliente@example.test' };
  let observer;
  const signIn = async () => {
    if (fixture.failLogin) throw new Error('E-mail ou senha incorretos. Tente novamente.');
    await observer(user);
    return user;
  };
  window.CastellariFirebase = {
    onAuthChange(callback) { observer = callback; callback(fixture.signedIn ? user : null); },
    getUserProfile: async () => {
      if (fixture.failProfile) throw new Error('Profile unavailable');
      return { name: 'Cliente Teste', phone: '' };
    },
    loadCatalogFromFirestore: async () => fixture.catalog || {},
    getBookedTimesForDay: async (date, ids, times) => {
      (fixture.availabilityDates ||= []).push(date);
      if (fixture.failAvailability) throw new Error('Consulta indisponível.');
      if (fixture.allDaysBusy || (fixture.firstDayBusy && date === fixture.availabilityDates[0])) {
        return ids.flatMap(barberId => times.map(time => ({ barberId, time })));
      }
      return fixture.bookedSlots || [];
    },
    signInWithEmail: signIn,
    signInWithGoogle: signIn,
    registerWithEmail: async ({ email, password }) => {
      fixture.registered = { email, password };
      return signIn();
    },
    resetPassword: async email => {
      if (fixture.failRecovery) throw new Error('Não foi possível enviar o link. Tente novamente.');
      fixture.recoveryEmails = [...(fixture.recoveryEmails || []), email];
    },
    formatFirebaseError: error => error.message,
    createBooking: async (payload) => {
      fixture.bookings.push(payload);
      await new Promise(resolve => { fixture.finishBooking = resolve; });
      if (fixture.failBooking) throw new Error('Horário ocupado. Escolha outro horário.');
      return { code: 'TEST-ONLY', barberId: payload.barberId };
    },
  };
  fixture.signOut = () => observer(null);
  window.dispatchEvent(new CustomEvent('castellari:firebase-ready', { detail: window.CastellariFirebase }));
`;

async function openBooking(options = {}) {
  const context = await browser.newContext({ viewport: options.desktop ? { width: 1280, height: 900 } : { width: 390, height: 844 }, reducedMotion: 'reduce' });
  await context.addInitScript(opts => {
    window.bookingTest = { ...opts, bookings: [] };
    if (opts.light) localStorage.setItem('castellari-theme-preference', 'light');
  }, options);
  await context.route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.origin !== origin) return route.abort();
    if (url.pathname === '/castellari-firebase.js') return route.fulfill({ contentType: 'text/javascript', body: firebaseFixture });
    return route.continue();
  });
  const page = await context.newPage();
  if (options.fixedDate) await page.clock.setFixedTime(new Date(options.fixedDate));
  const errors = [];
  page.on('pageerror', err => errors.push(err.message));
  await page.goto(origin + '/agendar.html');
  await page.locator('[data-quick-choice="corte-tradicional"]').click();
  await page.locator(options.desktop ? '#btn-step-1-next' : '#booking-continue').click();
  await page.locator('[data-barber-choice="felipe"]').click();
  await page.locator(options.desktop ? '#btn-step-2-next' : '#booking-continue').click();
  if (options.stopAtTimes) return { context, page, errors };
  await page.locator('[data-time]:not([disabled])').first().click();
  await page.locator(options.desktop ? '#btn-step-3-next' : '#booking-continue').click();
  await page.locator('[data-booking-step="4"]').waitFor({ state: 'visible' });
  const next = page.locator(options.desktop ? '#booking-review-next' : '#booking-continue');
  return { context, page, errors, next };
}

test('mobile: summary, email login, contact, explicit confirmation and duplicate protection', async () => {
  const { context, page, next, errors } = await openBooking({ failLogin: true });
  try {
    const recap = await page.locator('.booking-recap-box').innerText();
    assert.equal(await page.locator('#client-name').isVisible(), false);
    assert.equal(await next.innerText(), 'Confirmar agendamento');
    assert.equal(await next.evaluate(el => getComputedStyle(el.parentElement).position), 'fixed');
    await next.click();
    await page.getByRole('dialog').waitFor({ state: 'visible' });
    assert.equal(await page.locator('#booking-login-panel').isVisible(), true);
    assert.equal(await page.locator('#client-name').isVisible(), false);
    assert.equal(await page.locator('#booking-google-login svg').count(), 1);
    await page.keyboard.press('Tab');
    assert.equal(await page.evaluate(() => !!document.activeElement.closest('dialog')), true);
    await page.keyboard.press('Escape');
    assert.equal(await page.getByRole('dialog').isVisible(), false);
    assert.equal(await next.evaluate(el => el === document.activeElement), true);
    await next.click();
    await page.locator('#booking-email').fill('cliente@example.test');
    await page.locator('#booking-password').fill('test-only-password');
    await page.getByRole('button', { name: 'Entrar com e-mail', exact: true }).click();
    await page.locator('#booking-dialog-error').waitFor({ state: 'visible' });
    assert.match(await page.locator('#booking-dialog-error').innerText(), /incorretos/);
    await page.evaluate(() => { window.bookingTest.failLogin = false; });
    await page.getByRole('button', { name: 'Entrar com e-mail', exact: true }).click();
    await page.locator('#booking-contact-form').waitFor({ state: 'visible' });
    assert.equal(await page.locator('#booking-login-panel').isVisible(), false);
    await page.locator('#client-name').fill('   ');
    await page.locator('#client-phone').fill('123');
    await page.getByRole('button', { name: 'Revisar agendamento' }).click();
    assert.equal(await page.getByRole('dialog').isVisible(), true);
    await page.locator('#client-name').fill('Cliente Teste');
    await page.locator('#client-phone').fill('92999990000');
    await page.getByRole('button', { name: 'Revisar agendamento' }).click();
    assert.equal(await page.getByRole('dialog').isVisible(), false);
    assert.equal(await page.locator('.booking-recap-box').innerText(), recap);
    assert.equal(await page.evaluate(() => window.bookingTest.bookings.length), 0);
    assert.equal(await next.innerText(), 'Confirmar agendamento');
    await page.screenshot({ path: path.join(os.tmpdir(), 'castellari-review-mobile.png'), fullPage: true });
    await next.click();
    assert.equal(await next.isDisabled(), true);
    await page.locator('#booking-form').evaluate(form => form.requestSubmit());
    assert.equal(await page.evaluate(() => window.bookingTest.bookings.length), 1);
    await page.evaluate(() => window.bookingTest.finishBooking());
    await page.locator('#booking-success').waitFor({ state: 'visible' });
    await page.setViewportSize({ width: 360, height: 800 });
    const links = page.locator('#booking-success .record-actions a');
    assert.deepEqual(await links.allTextContents(), ['Abrir no WhatsApp', 'Ver em Minha Conta', 'Voltar ao catálogo']);
    const boxes = await links.evaluateAll(items => items.map(item => {
      const { left, width, height, top } = item.getBoundingClientRect();
      return { left, width, height, top };
    }));
    assert.ok(boxes.every(box => box.left === boxes[0].left && box.width === boxes[0].width && box.height === boxes[0].height && box.height >= 44));
    assert.ok(boxes[0].top < boxes[1].top && boxes[1].top < boxes[2].top);
    await page.screenshot({ path: path.join(os.tmpdir(), 'castellari-confirmacao-botoes.png'), fullPage: true });
    assert.deepEqual(errors, []);
  } finally { await context.close(); }
});

test('desktop: signed-in user skips login, edits contact, and session loss requires login again', async () => {
  const { context, page, next, errors } = await openBooking({ desktop: true, signedIn: true, light: true, failProfile: true });
  try {
    assert.equal(await page.locator('.booking-summary').isVisible(), false);
    const stepperFits = () => page.locator('.booking-stepper').evaluate(el => el.getBoundingClientRect().top >= document.querySelector('.site-header').getBoundingClientRect().bottom);
    assert.equal(await stepperFits(), true);
    await page.reload();
    assert.equal(await page.locator('[data-step-indicator="4"]').getAttribute('aria-current'), 'step');
    assert.equal(await stepperFits(), true);
    assert.equal(await page.locator('#booking-restored').isVisible(), true);
    await next.click();
    assert.equal(await page.locator('#booking-login-panel').isVisible(), false);
    assert.equal(await page.locator('#client-name').isVisible(), true);
    await page.locator('#client-phone').fill('92999990000');
    await page.getByRole('button', { name: 'Revisar agendamento' }).click();
    await page.getByRole('button', { name: 'Editar dados' }).click();
    await page.locator('#client-name').fill('Nome revisado');
    await page.getByRole('button', { name: 'Revisar agendamento' }).click();
    assert.equal(await page.locator('#recap-client-name').innerText(), 'Nome revisado');
    await page.evaluate(() => window.bookingTest.signOut());
    assert.equal(await next.innerText(), 'Confirmar agendamento');
    await next.click();
    assert.equal(await page.locator('#booking-login-panel').isVisible(), true);
    assert.equal(await page.evaluate(() => window.bookingTest.bookings.length), 0);
    assert.deepEqual(errors, []);
  } finally { await context.close(); }
});

test('mobile: Google login, small viewport, and failed booking keep the selection for retry', async () => {
  const { context, page, next, errors } = await openBooking({ failBooking: true });
  try {
    await page.setViewportSize({ width: 320, height: 568 });
    await next.click();
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    await page.screenshot({ path: path.join(os.tmpdir(), 'castellari-login-mobile.png') });
    await page.locator('#booking-google-login').click();
    await page.locator('#booking-contact-form').waitFor({ state: 'visible' });
    await page.locator('#client-phone').fill('92999990000');
    await page.getByRole('button', { name: 'Revisar agendamento' }).click();
    await next.click();
    await page.evaluate(() => window.bookingTest.finishBooking());
    await page.locator('#booking-error').waitFor({ state: 'visible' });
    assert.match(await page.locator('#booking-error').innerText(), /ocupado/);
    assert.equal(await next.isEnabled(), true);
    assert.equal(await page.locator('#booking-success').isVisible(), false);
    assert.equal(await page.locator('#recap-services').innerText(), 'Corte');
    assert.deepEqual(errors, []);
  } finally { await context.close(); }
});

test('mobile: an availability failure keeps the chosen time until a date actually changes', async () => {
  const { context, page, errors } = await openBooking();
  try {
    const saved = await page.locator('#recap-datetime').innerText();
    await page.locator('[data-step-indicator="3"]').click();
    await page.evaluate(() => {
      window.bookingTest.failAvailability = true;
      window.dispatchEvent(new Event('online'));
    });
    const retry = page.getByRole('button', { name: 'Tentar novamente' });
    await retry.waitFor();
    assert.equal(await page.locator('#recap-datetime').textContent(), saved);
    await page.evaluate(() => { window.bookingTest.failAvailability = false; });
    await retry.click();
    await page.locator('[data-time][aria-pressed="true"]').waitFor();
    await page.locator('[data-day]').nth(1).click();
    await page.locator('[data-time]:not([disabled])').first().waitFor();
    assert.equal(await page.locator('[data-time][aria-pressed="true"]').count(), 0);
    assert.deepEqual(errors, []);
  } finally { await context.close(); }
});

test('mobile: create an email account inside the dialog without losing the selected appointment', async () => {
  const { context, page, next, errors } = await openBooking();
  try {
    const recap = await page.locator('.booking-recap-box').innerText();
    await next.click();
    await page.getByRole('button', { name: 'Criar conta', exact: true }).click();
    assert.equal(await page.locator('#booking-register-form').isVisible(), true);
    await page.locator('#booking-register-email').fill('novo@example.test');
    await page.locator('#booking-register-password').fill('password123');
    await page.locator('#booking-register-confirm').fill('mismatch');
    await page.getByRole('button', { name: 'Criar conta e continuar' }).click();
    assert.equal(await page.evaluate(() => window.bookingTest.registered || null), null);
    await page.locator('#booking-register-confirm').fill('password123');
    await page.getByRole('button', { name: 'Criar conta e continuar' }).click();
    await page.locator('#booking-contact-form').waitFor({ state: 'visible' });
    assert.equal(await page.locator('#booking-register-form').isVisible(), false);
    await page.locator('#client-phone').fill('92999990000');
    await page.getByRole('button', { name: 'Revisar agendamento' }).click();
    assert.equal(await page.locator('.booking-recap-box').innerText(), recap);
    assert.equal(await page.evaluate(() => window.bookingTest.bookings.length), 0);
    assert.equal(await next.innerText(), 'Confirmar agendamento');
    assert.deepEqual(errors, []);
  } finally { await context.close(); }
});

test('mobile: service controls follow scrolling; selecting a time waits for Próximo', async () => {
  const context = await browser.newContext({ viewport: { width: 390, height: 640 } });
  try {
    await context.addInitScript(() => { window.bookingTest = { bookings: [] }; });
    await context.route('**/*', route => {
      const url = new URL(route.request().url());
      if (url.origin !== origin) return route.abort();
      if (url.pathname === '/castellari-firebase.js') return route.fulfill({ contentType: 'text/javascript', body: firebaseFixture });
      return route.continue();
    });
    const page = await context.newPage();
    await page.goto(origin + '/agendar.html');
    await page.locator('#booking-catalog-toggle').click();
    await page.locator('[data-service-tab="all"]').click();
    await page.evaluate(() => scrollTo(0, document.body.scrollHeight / 2));
    const bar = await page.locator('#booking-sticky-bar').boundingBox();
    assert.equal(await page.locator('#booking-sticky-bar').evaluate(el => getComputedStyle(el).position), 'fixed');
    assert.ok(bar.y + bar.height <= 641);
    await page.locator('input[value="corte-tradicional"]').check();
    await page.locator('#booking-continue').click();
    await page.locator('[data-barber-choice="felipe"]').click();
    assert.equal(await page.locator('[data-booking-step="2"]').isVisible(), true);
    await page.locator('#booking-continue').click();
    await page.locator('[data-day]').first().click();
    await page.locator('[data-time]:not([disabled])').first().click();
    assert.equal(await page.locator('[data-booking-step="3"]').isVisible(), true);
    await page.locator('#booking-continue').click();
    assert.equal(await page.locator('[data-booking-step="4"]').isVisible(), true);
  } finally { await context.close(); }
});

test('mobile: common choices are shown first; the full catalog remains searchable and additive', async () => {
  const context = await browser.newContext({ viewport: { width: 390, height: 700 }, reducedMotion: 'reduce' });
  try {
    await context.addInitScript(() => { window.bookingTest = { bookings: [] }; });
    await context.route('**/*', route => {
      const url = new URL(route.request().url());
      if (url.origin !== origin) return route.abort();
      if (url.pathname === '/castellari-firebase.js') return route.fulfill({ contentType: 'text/javascript', body: firebaseFixture });
      return route.continue();
    });
    const page = await context.newPage();
    await page.goto(origin + '/agendar.html');
    await page.screenshot({ path: path.join(os.tmpdir(), 'castellari-service-choices-mobile.png') });
    assert.deepEqual(await page.locator('.booking-quick-text strong').allTextContents(), [
      'Corte', 'Barba', 'Corte Infantil', 'Barboterapia', 'Limpeza de Sobrancelha', 'Terapia Capilar',
    ]);
    assert.equal(await page.locator('#booking-catalog-panel').isVisible(), false);
    await page.locator('[data-quick-choice="corte-tradicional"]').click();
    await page.locator('[data-quick-choice="barba-tradicional"]').click();
    assert.equal(await page.locator('#selected-service-count').innerText(), '2 serviços selecionados');
    assert.equal(await page.locator('[data-quick-choice="corte-tradicional"]').getAttribute('aria-pressed'), 'true');
    assert.equal(await page.locator('[data-quick-choice="barba-tradicional"]').getAttribute('aria-pressed'), 'true');
    await page.locator('[data-quick-choice="corte-tradicional"]').click();
    assert.equal(await page.locator('#selected-service-count').innerText(), '1 serviço selecionado');
    assert.equal(await page.locator('[data-quick-choice="barba-tradicional"]').getAttribute('aria-pressed'), 'true');
    await page.locator('[data-quick-choice="corte-tradicional"]').click();
    await page.locator('#booking-catalog-toggle').click();
    await page.locator('#booking-service-search').fill('depilação');
    await page.locator('input[value="depilacao-cera-avulsa"]').check();
    assert.equal(await page.locator('#selected-service-count').innerText(), '3 serviços selecionados');
    assert.equal(await page.locator('[data-quick-choice="corte-tradicional"]').getAttribute('aria-pressed'), 'true');
    assert.equal(await page.locator('[data-quick-choice="barba-tradicional"]').getAttribute('aria-pressed'), 'true');
    await page.locator('#booking-catalog-toggle').click();
    assert.equal(await page.locator('#booking-catalog-panel').isVisible(), false);
    assert.equal(await page.locator('#selected-service-count').innerText(), '3 serviços selecionados');
    await page.locator('#booking-continue').click();
    assert.equal(await page.locator('[data-booking-step="2"]').isVisible(), true);
  } finally { await context.close(); }
});

test('mobile: persistent navigation, scrollable choices and preserved barber choice', async () => {
  const context = await browser.newContext({ viewport: { width: 390, height: 700 }, reducedMotion: 'reduce' });
  try {
    await context.addInitScript(() => { window.bookingTest = { bookings: [] }; });
    await context.route('**/*', route => {
      const url = new URL(route.request().url());
      if (url.origin !== origin) return route.abort();
      if (url.pathname === '/castellari-firebase.js') return route.fulfill({ contentType: 'text/javascript', body: firebaseFixture });
      return route.continue();
    });
    const page = await context.newPage();
    await page.goto(origin + '/agendar.html');
    assert.equal(await page.locator('.booking-summary').isVisible(), false);
    assert.equal(await page.locator('#booking-reset').isVisible(), false);
    await page.screenshot({ path: path.join(os.tmpdir(), 'castellari-compact-services.png') });
    await page.locator('[data-quick-choice="corte-tradicional"]').click();
    assert.match(await page.locator('#booking-mobile-total').innerText(), /40 min.*50,00/);
    await page.locator('#booking-continue').click();
    assert.equal(await page.locator('[data-barber-choice]').first().getAttribute('data-barber-choice'), 'sem-preferencia');
    assert.equal(await page.locator('#booking-sticky-bar').evaluate(el => getComputedStyle(el).position), 'fixed');
    await page.screenshot({ path: path.join(os.tmpdir(), 'castellari-compact-barbers.png') });
    await page.locator('[data-barber-choice="felipe"]').click();
    assert.equal(await page.locator('[data-booking-step="2"]').isVisible(), true);
    assert.equal(await page.locator('[data-barber-choice="felipe"]').evaluate(el => el === document.activeElement), true);
    await page.locator('#booking-continue').click();
    await page.locator('[data-day]').first().click();
    await page.locator('[data-time]:not([disabled])').first().click();
    assert.equal(await page.locator('#booking-sticky-bar').evaluate(el => getComputedStyle(el).position), 'fixed');
    await page.screenshot({ path: path.join(os.tmpdir(), 'castellari-compact-times.png') });
    assert.equal(await page.locator('[data-booking-step="3"]').isVisible(), true);
    await page.setViewportSize({ width: 390, height: 844 });
    assert.equal(await page.locator('#booking-sticky-bar').evaluate(el => getComputedStyle(el).position), 'fixed');
    assert.equal(await page.locator('.site-footer').isVisible(), false);
    await page.screenshot({ path: path.join(os.tmpdir(), 'castellari-times-tall-mobile.png') });
  } finally { await context.close(); }
});

test('mobile: password recovery sends the email and keeps the selected booking', async () => {
  const { context, page, next, errors } = await openBooking({ failRecovery: true });
  try {
    const recap = await page.locator('.booking-recap-box').innerText();
    await next.click();
    await page.locator('#booking-email').fill('cliente@example.test');
    await page.getByRole('button', { name: 'Esqueci minha senha' }).click();
    assert.equal(await page.locator('#booking-recovery-email').inputValue(), 'cliente@example.test');
    await page.getByRole('button', { name: 'Enviar link de recuperação' }).click();
    await page.locator('#booking-dialog-error').waitFor({ state: 'visible' });
    assert.equal(await page.getByRole('dialog').isVisible(), true);
    await page.evaluate(() => { window.bookingTest.failRecovery = false; });
    await page.getByRole('button', { name: 'Enviar link de recuperação' }).click();
    await page.getByText('Se esse e-mail tiver uma conta').waitFor({ state: 'visible' });
    assert.deepEqual(await page.evaluate(() => window.bookingTest.recoveryEmails), ['cliente@example.test']);
    await page.getByRole('button', { name: 'Voltar para o login' }).click();
    assert.equal(await page.locator('#booking-login-form').isVisible(), true);
    await page.locator('#booking-dialog-close').click();
    assert.equal(await page.locator('.booking-recap-box').innerText(), recap);
    assert.equal(await page.evaluate(() => window.bookingTest.bookings.length), 0);
    assert.deepEqual(errors, []);
  } finally { await context.close(); }
});

test('homepage: catalog and team previews, two plans and direct contact', async () => {
  const context = await browser.newContext({ viewport: { width: 390, height: 700 }, reducedMotion: 'reduce' });
  try {
    await context.addInitScript(() => { window.bookingTest = { bookings: [] }; });
    await context.route('**/*', route => {
      const url = new URL(route.request().url());
      if (url.origin !== origin) return route.abort();
      if (url.pathname === '/castellari-firebase.js') return route.fulfill({ contentType: 'text/javascript', body: firebaseFixture });
      return route.continue();
    });
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.goto(origin + '/index.html');
    assert.equal(await page.locator('.hero-booking-button').getAttribute('href'), 'agendar.html');
    assert.equal(await page.locator('.hero-actions a[href="#clube"]').count(), 1);
    const account = page.locator('.hero-account-access a');
    assert.equal(await account.innerText(), 'Minha conta');
    assert.equal(await account.getAttribute('href'), 'conta.html');
    assert.ok((await account.boundingBox()).y < 700);
    assert.deepEqual(await page.locator('#home-services-grid h3').allTextContents(), ['Corte', 'Barba', 'Barboterapia', 'Corte Infantil']);
    assert.equal(await page.locator('#home-services-grid a').first().getAttribute('href'), 'agendar.html?service=corte-tradicional');
    assert.ok(await page.locator('#home-team-grid a[href^="agendar.html?barber="]').count());
    assert.equal(await page.locator('.home-faq details').count(), 3);
    assert.equal(await page.locator('main > .home-hero + #clube').count(), 1);
    assert.equal(await page.locator('.shop-hours').count(), 1);
    const combos = page.locator('#promotional-combos-grid .service-card');
    assert.deepEqual(await combos.locator('h3').allTextContents(), ['Rápido e Eficiente', 'Visual Completo', 'Pele em Dia']);
    assert.deepEqual(await combos.locator('.service-badge').allTextContents(), Array(3).fill('Valor promocional'));
    assert.match(await combos.last().innerText(), /R\$\s*160,00/);
    assert.equal(await combos.first().getAttribute('href'), 'agendar.html?service=combo-7-rapido-eficiente');
    assert.equal(await page.locator('[data-offer=clubFrom85]').isVisible(), false);
    assert.match(await page.locator('.home-location .shop-hours').innerText(), /Domingo, 9h às 13h/);
    assert.deepEqual(await page.locator('.home-club-card h3').allTextContents(), ['ESSENCIAL - Corte', 'ESSENCIAL - Corte + Barba']);
    assert.equal(await page.locator('.home-club-benefit').first().isVisible(), false);
    assert.equal(await page.locator('.home-club-price span').filter({ hasText: 'por mês' }).count(), 2);
    assert.equal(await page.locator('#home-club-all-link').innerText(), 'Comparar os 6 planos mensais →');
    assert.deepEqual(await page.locator('.home-club-card a').evaluateAll(links => links.map(link => new URL(link.href).searchParams.get('plano'))), ['essencial-corte', 'essencial-corte-barba']);
    assert.equal(await page.locator('a[href="planos.html"]').count() > 0, true);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    await page.screenshot({ path: path.join(os.tmpdir(), 'castellari-home-plans-mobile.png'), fullPage: true });
    await page.setViewportSize({ width: 320, height: 568 });
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    await page.setViewportSize({ width: 390, height: 700 });
    await page.getByRole('link', { name: 'Ver todos os combos' }).click();
    assert.match(page.url(), /\/servicos\.html#combos$/);
    await combos.nth(6).waitFor();
    assert.deepEqual(await combos.locator('h3').allTextContents(), ['Rápido e Eficiente', 'Visual Completo', 'Pele em Dia', 'Essencial', 'Cuidado Total', 'Premium', 'Experiência Completa']);
    await page.goto(origin + '/index.html');
    await page.locator('#home-club-all-link').click();
    assert.equal(await page.locator('h1').innerText(), 'Planos mensais');
    await page.locator('.plan-card h3').nth(5).waitFor();
    assert.equal(await page.locator('.plan-card h3').count(), 6);
    const contact = new URL(await page.locator('.plan-contact-actions .button').first().getAttribute('href'));
    assert.equal(contact.origin + contact.pathname, 'https://wa.me/5592985803578');
    const firstPlan = await page.locator('.plan-card h3').first().innerText();
    assert.equal(contact.searchParams.get('text'), `Olá! Tenho interesse no plano ${firstPlan}. Pode me passar mais informações?`);
    await page.goto(origin + '/index.html');
    await page.setViewportSize({ width: 1280, height: 900 });
    const cards = await page.locator('.home-club-card').evaluateAll(items => items.map(item => item.getBoundingClientRect().top));
    assert.equal(cards[0], cards[1]);
    assert.equal(await page.locator('.home-club-benefit').first().isVisible(), true);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    assert.deepEqual(errors, []);
  } finally { await context.close(); }
});

test('booking: occupied slots are disabled and a restored selection can be cleared', async () => {
  const { context, page } = await openBooking({ bookedSlots: [{ barberId: 'felipe', time: '09:00' }] });
  try {
    await page.reload();
    assert.equal(await page.locator('#booking-restored').isVisible(), true);
    await page.locator('#booking-prev').click();
    const occupied = page.locator('[data-time="09:00"]').filter({ hasText: 'Ocupado' });
    await occupied.waitFor();
    assert.equal(await occupied.isDisabled(), true);
    await page.getByRole('button', { name: 'Limpar seleção' }).click();
    await page.reload();
    assert.equal(await page.locator('#booking-restored').isVisible(), false);
    assert.equal(await page.locator('[data-booking-step="1"]').isVisible(), true);
    assert.equal(await page.locator('[data-quick-choice="corte-tradicional"]').getAttribute('aria-pressed'), 'false');
    assert.equal(await page.locator('#booking-reset').isVisible(), false);
  } finally { await context.close(); }
});

test('compact layouts: shared contact, sticky header and no horizontal overflow in both themes', async () => {
  const context = await browser.newContext({ reducedMotion: 'reduce' });
  try {
    await context.addInitScript(() => { window.bookingTest = { bookings: [] }; });
    await context.route('**/*', route => {
      const url = new URL(route.request().url());
      if (url.origin !== origin) return route.abort();
      if (url.pathname === '/castellari-firebase.js') return route.fulfill({ contentType: 'text/javascript', body: firebaseFixture });
      return route.continue();
    });
    const page = await context.newPage();
    for (const width of [360, 390, 412]) {
      await page.setViewportSize({ width, height: 800 });
      for (const route of ['index', 'servicos', 'equipe', 'planos', 'agendar', 'conta', 'admin']) {
        await page.goto(`${origin}/${route}.html`);
        for (const theme of ['dark', 'light']) {
          const activeTheme = await page.locator('html').getAttribute('data-theme');
          if ((activeTheme || 'dark') !== theme) await page.locator('[data-theme-toggle]').click();
          const position = await page.evaluate(() => {
            window.scrollTo({ top: 500, behavior: 'instant' });
            const header = document.querySelector('.site-header').getBoundingClientRect();
            const contact = document.querySelector('.whatsapp-shortcut').getBoundingClientRect();
            const menu = document.querySelector('[data-menu-toggle]').getBoundingClientRect();
            const logo = document.querySelector('.header-row .brand').getBoundingClientRect();
            const main = document.querySelector('main');
            return {
              overflow: Math.max(document.documentElement.scrollWidth, main.scrollWidth) > innerWidth,
              header: Math.round(header.top),
              bookingLinks: document.querySelectorAll('.site-header a[href="agendar.html"]').length,
              contactInHeader: contact.top >= header.top && contact.bottom <= header.bottom && contact.right <= innerWidth && contact.width >= 44,
              contactOverlap: contact.left < menu.right && menu.left < contact.right,
              menuVisible: menu.top >= 0 && menu.right <= innerWidth && menu.height >= 44,
              brandOverlap: logo.right > document.querySelector('[data-theme-toggle]').getBoundingClientRect().left,
            };
          });
          assert.deepEqual(position, { overflow: false, header: 0, bookingLinks: 0, contactInHeader: true, contactOverlap: false, menuVisible: true, brandOverlap: false }, `${route} ${width}px ${theme}`);
          await page.locator('[data-menu-toggle]').click();
          assert.equal(await page.locator('.mobile-contact-link').isVisible(), true);
          await page.locator('[data-menu-toggle]').click();
        }
      }
    }
  } finally { await context.close(); }
});

test('availability opens the first day with a slot and keeps the time unselected', async () => {
  const { context, page } = await openBooking({ firstDayBusy: true, stopAtTimes: true });
  try {
    await page.locator('[data-time]:enabled').first().waitFor();
    assert.equal(await page.locator('[data-day]').first().getAttribute('aria-pressed'), 'false');
    assert.equal(await page.locator('[data-day]').nth(1).getAttribute('aria-pressed'), 'true');
    assert.equal(await page.locator('[data-time][aria-pressed="true"]').count(), 0);
    await page.locator('[data-day]').first().click();
    await page.locator('[data-time]:disabled').first().waitFor();
    assert.equal(await page.locator('[data-day]').first().getAttribute('aria-pressed'), 'true');
    assert.equal(await page.locator('[data-time]:enabled').count(), 0);
  } finally { await context.close(); }
});

test('availability distinguishes a failed lookup from a fully booked schedule', async () => {
  const { context, page } = await openBooking({ failAvailability: true, allDaysBusy: true, stopAtTimes: true });
  try {
    const retry = page.getByRole('button', { name: 'Tentar novamente' });
    await retry.waitFor();
    await page.evaluate(() => { window.bookingTest.failAvailability = false; });
    await retry.click();
    await page.getByText('Nenhum horário livre nas datas exibidas.').waitFor();
    assert.equal(await page.locator('[data-day][aria-pressed="true"]').count(), 0);
    assert.equal(await page.evaluate(() => new Set(window.bookingTest.availabilityDates).size), await page.locator('[data-day]').count());
  } finally { await context.close(); }
});

test('default agenda includes Sunday and respects the closing hours of both weekend days', async () => {
  const settings = { openingTime: '09:00', closingTime: '20:00' };
  const { context, page } = await openBooking({ fixedDate: '2026-12-11T14:00:00Z', catalog: { settings }, stopAtTimes: true });
  try {
    await page.locator('[data-time]:enabled').first().waitFor();
    assert.equal(await page.locator('[data-day="2026-12-12"]').getAttribute('aria-pressed'), 'true');
    assert.equal(await page.locator('[data-time]').last().getAttribute('data-time'), '18:00');
    await page.locator('[data-day="2026-12-13"]').click();
    await page.locator('[data-time]:enabled').first().waitFor();
    assert.equal(await page.locator('[data-time]').first().getAttribute('data-time'), '09:00');
    assert.equal(await page.locator('[data-time]').last().getAttribute('data-time'), '12:00');
    assert.equal(await page.evaluate(() => window.bookingTest.bookings.length), 0);
  } finally { await context.close(); }
});

test('catalog keeps the unconfirmed offer hidden and separates services that require WhatsApp', async () => {
  const { context, page } = await openAdmin(true);
  try {
    await page.goto(origin + '/servicos.html');
    await page.locator('#contact-services-grid .contact-service-card').first().waitFor();
    const consultation = page.locator('#contact-services-grid');
    assert.match(await consultation.innerText(), /Micropigmentação.*[\s\S]*Valor sob avaliação/);
    assert.match(await consultation.locator('a').first().getAttribute('href'), /^https:\/\/wa\.me\/5592985803578\?/);
    assert.doesNotMatch(await consultation.innerText(), /R\$/);
    await page.locator('#service-search').fill('Clientes Novos');
    await page.getByText('Nenhum serviço encontrado. Tente outro termo ou categoria.').waitFor();
    await page.goto(origin + '/agendar.html?service=corte-novo');
    assert.equal(await page.locator('[data-booking-step="1"]').isVisible(), true);
    assert.equal(await page.locator('#booking-reset').isVisible(), false);
  } finally { await context.close(); }
});

const adminFixture = `
  const fixture = window.adminFixture;
  const appointments = [
    { id:'today-late', clientName:'Hoje à tarde', dateIso:'2026-12-10', time:'16:00', status:'confirmed' },
    { id:'past', clientName:'Pedido antigo', dateIso:'2026-12-09', time:'09:00', status:'pending' },
    { id:'next-late', clientName:'Próximo tarde', dateIso:'2026-12-11', time:'15:00', status:'confirmed' },
    { id:'today-early', clientName:'Hoje cedo', dateIso:'2026-12-10', time:'09:00', status:'pending' },
    { id:'next-early', clientName:'Próximo cedo', dateIso:'2026-12-11', time:'10:00', status:'confirmed' },
  ].map(appointment => ({ totalPrice: 50, barberName: 'Profissional de exemplo', serviceNames: ['Corte'], ...appointment }));
  export const onAuthChange = callback => callback({ uid:'fixture-user',displayName:'Conta fictícia' });
  export const checkIsAdmin = async () => fixture.authorized ? {name:'Admin fictício'} : null;
  export const formatFirebaseError = error => error.message;
  export const getAllAppointments = async () => { fixture.appointmentReads++; return appointments.map(a=>({...a})); };
  export const getAllPlanRequests = async () => [{ id:'request', clientName:'Cliente do Clube', planName:'Plano fictício', status:'pending' }];
  export const getAllPromotions = async () => [];
  export const loadCatalogFromFirestore = async () => ({
    services:[{id:'beard',name:'Tratamento',category:'Barba e estética',price:40,duration:25},{id:'cut',name:'Corte',category:'Cortes',price:50,duration:40}],
    plans:[{id:'plan',name:'Plano fictício',price:100,slots:2}],
  });
  export const updateAppointmentStatus = async (record, status) => {
    fixture.actions.push([record.id,status]);
    appointments.find(a=>a.id===record.id).status = status;
  };
  export const deletePromotion = async () => {};
  export const logout = async () => {};
  export const saveCatalogItem = async () => {};
  export const savePromotion = async () => {};
  export const saveShopSettings = async () => {};
  export const seedCatalogFromLocal = async () => {};
  export const updatePlanRequestStatus = async () => {};
`;

async function openAdmin(authorized) {
  const context = await browser.newContext({ viewport: { width: 1366, height: 768 }, timezoneId: 'UTC', reducedMotion: 'reduce' });
  await context.addInitScript(allowed => { window.adminFixture = { authorized: allowed, appointmentReads: 0, actions: [] }; }, authorized);
  await context.route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.origin !== origin) return route.abort();
    if (url.pathname === '/castellari-firebase.js') return route.fulfill({ contentType: 'text/javascript', body: adminFixture });
    return route.continue();
  });
  const page = await context.newPage();
  await page.clock.setFixedTime(new Date('2026-12-11T02:00:00Z'));
  await page.goto(origin + '/admin.html');
  return { context, page };
}

test('admin: compact agenda uses Manaus date, groups requests and keeps confirmation explicit', async () => {
  const { context, page } = await openAdmin(true);
  try {
    const rows = page.locator('.admin-agenda-row');
    const names = () => rows.locator('h3').allTextContents();
    await rows.first().waitFor();
    assert.deepEqual(await names(), ['Hoje cedo', 'Hoje à tarde']);
    assert.equal(await page.getByRole('button', { name: 'Confirmar', exact: true }).count(), 1);
    assert.equal(await page.getByRole('button', { name: 'Concluir', exact: true }).count(), 1);
    await page.screenshot({ path: path.join(os.tmpdir(), 'castellari-admin-desktop.png') });
    await page.locator('[data-agenda-view=upcoming]').click();
    assert.deepEqual(await names(), ['Próximo cedo', 'Próximo tarde']);
    await page.locator('[data-agenda-view=pending]').click();
    assert.deepEqual(await names(), ['Hoje cedo', 'Pedido antigo']);
    assert.equal(await page.getByRole('button', { name: 'Concluir', exact: true }).count(), 0);
    await rows.first().getByRole('button', { name: 'Confirmar', exact: true }).click();
    await page.getByText('Agendamento atualizado.').waitFor();
    assert.deepEqual(await names(), ['Pedido antigo']);
    assert.deepEqual(await page.evaluate(() => window.adminFixture.actions), [['today-early','confirmed']]);
    await page.locator('[data-agenda-view=history]').click();
    assert.deepEqual(await names(), ['Pedido antigo']);
    await page.locator('[data-agenda-view=today]').click();
    await page.locator('#admin-status-filter').selectOption('pending');
    await page.getByText('Nenhum agendamento com este status nesta visão.').waitFor();
    await page.locator('#admin-status-filter').selectOption('');
    await page.setViewportSize({ width: 390, height: 844 });
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 390);
    await page.screenshot({ path: path.join(os.tmpdir(), 'castellari-admin-mobile.png') });
  } finally { await context.close(); }
});

test('admin: services, plans and club requests have separate views; search preserves an unsaved price', async () => {
  const { context, page } = await openAdmin(true);
  try {
    await page.locator('[data-admin-tab=services]').click();
    await page.getByRole('heading', { name: 'Tratamento' }).waitFor();
    assert.equal(await page.getByRole('heading', { name: 'Plano fictício' }).isVisible(), false);
    const price = page.locator('#admin-services-list .record-card').filter({ hasText:'Tratamento' }).locator('[data-srv-price]');
    await price.fill('42');
    await page.getByRole('searchbox').fill('corte');
    assert.equal(await price.isVisible(), false);
    await page.getByRole('searchbox').fill('estetica');
    assert.equal(await price.inputValue(), '42');
    assert.equal(await price.isVisible(), true);
    await page.locator('[data-admin-tab=plans]').click();
    await page.getByRole('heading', { name: 'Plano fictício', exact: true }).waitFor();
    await page.getByText(/Cliente do Clube/).waitFor();
    assert.equal(await price.isVisible(), false);
    await page.locator('[data-admin-tab=profile]').click();
    assert.equal(await page.locator('#seed-catalog-btn').isVisible(), false);
    await page.getByText('Configuração do catálogo', { exact: true }).click();
    assert.equal(await page.locator('#seed-catalog-btn').isVisible(), true);
  } finally { await context.close(); }
});

test('admin: an unauthorized account cannot load the agenda', async () => {
  const { context, page } = await openAdmin(false);
  try {
    await page.getByText('Acesso ao painel não liberado').waitFor();
    assert.equal(await page.locator('#admin-panel').isVisible(), false);
    assert.equal(await page.evaluate(() => window.adminFixture.appointmentReads), 0);
  } finally { await context.close(); }
});

test('branding: SVG logo and favicon on the storefront and admin in both themes', async () => {
  const { context, page } = await openAdmin(true);
  try {
    for (const route of ['admin', 'index']) {
      await page.goto(origin + '/' + route + '.html');
      if (route === 'admin') await page.locator('#admin-panel').waitFor();
      assert.match(await page.locator('link[rel=icon]').getAttribute('href'), /favicon\.svg\?v=2$/);
      for (const [size, width] of [['desktop', 1366], ['mobile', 390]]) {
        await page.setViewportSize({ width, height: size === 'desktop' ? 768 : 844 });
        for (const theme of ['dark', 'light']) {
          if (await page.locator('html').getAttribute('data-theme') !== theme) {
            await page.locator('[data-theme-toggle]').click();
          }
          const mark = '.header-row .brand-' + (size === 'desktop' ? 'lockup' : 'symbol');
          await page.waitForFunction(selector => document.querySelector(selector + ' use').getBBox().width > 0, mark);
          assert.equal(await page.locator(mark).isVisible(), true);
          const hiddenMark = '.header-row .brand-' + (size === 'desktop' ? 'symbol' : 'lockup');
          assert.equal(await page.locator(hiddenMark).isVisible(), false);
          const ink = await page.locator(mark).evaluate(el => getComputedStyle(el).getPropertyValue('--brand-ivory').trim());
          assert.equal(ink, theme === 'dark' ? '#f4f0e7' : '#173a2d');
          if (route === 'index') {
            const footerInk = await page.locator('.site-footer .brand').evaluate(el => getComputedStyle(el).getPropertyValue('--brand-ivory').trim());
            assert.equal(footerInk, '#f4f0e7');
          }
          await page.screenshot({ path: path.join(os.tmpdir(), `castellari-marca-${route}-${size}-${theme}.png`) });
        }
      }
    }
    const favicon = await context.request.get(origin + '/favicon.svg?v=2');
    assert.equal(favicon.status(), 200);
    assert.match(await favicon.text(), /viewBox="0 0 32 32"/);
  } finally { await context.close(); }
});

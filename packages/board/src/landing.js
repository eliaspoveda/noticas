import { copy as t, phrases as p, escapeHTML as e } from './text.js';
import { icon } from './icons.js';

// Returning visitors look for Sign in in the top corner; the page itself invites newcomers to create an account.
export const landingHeaderHTML = () => `<header class="landing-header">
  <p class="signin-brand"><img src="./favicon.svg#brand" alt="" width="28" height="28"> Noticas</p>
  <button type="button" class="text-button landing-sign-in" data-landing="sign-in">${t.signIn}</button>
</header>`;

export const landingIntroHTML = () => {
  const [before, highlight, after] = t.landingHeadline;
  return `<div class="landing-intro">
  <h1 class="landing-headline">${before}<em>${highlight}</em><br class="landing-headline-break">${after}</h1>
  <ul class="landing-points">${t.landingPoints.map(point => `<li>${icon('check')}<strong>${point}</strong></li>`).join('')}</ul>
</div>`;
};

// The Android app's first screen. People get here after choosing the app in the store, so it doesn't pitch the
// product: the brand sits in the middle and the two ways in sit at the bottom, within reach of a thumb.
/** @param {boolean} signupEnabled */
export const androidLandingHTML = signupEnabled => {
  const [before, highlight, after] = t.landingHeadline;
  return `<div class="android-landing">
  <div class="android-landing-brand">
    <img src="./favicon.svg#brand" alt="" width="72" height="72">
    <h1>Noticas</h1>
    <p>${before}<em>${highlight}</em>${after}</p>
  </div>
  <div class="android-landing-actions">${signupEnabled
    ? `<button type="button" class="primary-button" data-landing="create">${t.createAccount}</button>
    <button type="button" class="secondary-button" data-landing="sign-in">${t.signIn}</button>`
    : `<button type="button" class="primary-button" data-landing="sign-in">${t.signIn}</button>`}
  </div>
</div>`;
};

// A small board drawn from the theme's colours, so it matches whichever theme is on. It plays itself, adding,
// completing and deleting tasks, switching categories, and carrying a task onto another category's tab. It is a picture of the board, not one to use: it can do far less than the
// real board, so visitors only watch it.
export const landingDemoHTML = () => `<div class="landing-demo">
  <div class="landing-shot" role="img" aria-label="${t.landingDemo.label}">
    <div class="landing-demo-tabs">${t.landingDemo.categories.map(({ name }, index) =>
      `<span class="landing-demo-tab" data-demo-category="${index}"${index ? '' : ' data-current'}>${e(name)}</span>`).join('')}
      <span class="landing-demo-more">${icon('chevron-down')}</span>
    </div>
    <div class="landing-demo-board"></div>
  </div>
</div>`;

let lastId = 0;
const sampleBoard = () => t.landingDemo.categories.map(({ lists }) => lists.map(({ name, tasks, done = 0 }) => ({
  name, done, tasks: tasks.map(title => ({ id: ++lastId, title })),
})));

const taskHTML = task => `<li class="landing-demo-task" data-demo-task="${task.id}">
  <span class="landing-demo-box">${icon('check')}</span><span class="landing-demo-title">${e(task.title)}</span>
</li>`;

const listHTML = (list, index) => `<section class="landing-demo-list" data-demo-list="${index}">
  <header><h3>${e(list.name)}</h3>${icon('dots')}</header>
  <p class="landing-demo-add">${icon('plus')}<span>${t.addTask}</span></p>
  <ul>${list.tasks.map(taskHTML).join('')}</ul>
  <p class="landing-demo-completed"${list.done ? '' : ' hidden'}>${icon('chevron-right')}<span>${p.completed(list.done)}</span></p>
</section>`;

// The real board's timings, so the sample moves the same way: smooth easing that settles without overshoot or bounce.
const switchTiming = { duration: 180, easing: 'cubic-bezier(.2,.8,.2,1)' };
const rowTiming = { duration: 260, easing: 'cubic-bezier(.4,0,.2,1)', fill: /** @type {const} */ ('both') };
// A row's space and its clip change at the same rate, so the rows around it glide instead of jumping. Heights come from
// offsetHeight, in the row's own pixels: on large screens the board is zoomed, and a zoomed measurement would be zoomed
// again as a margin, carrying the rows past their place.
const shownRow = { marginBlockEnd: '0px', clipPath: 'inset(0)' };
const hiddenRow = height => ({ marginBlockEnd: `-${height}px`, clipPath: 'inset(0 0 100%)' });
const moveRow = (row, frames, timing = rowTiming) => row.animate(frames, timing).finished.catch(() => {});
// A deleted task is swiped toward the end of the line as it fades, its space stays empty for a moment, and then the
// tasks below slide up into it.
const deleteFade = { duration: 220, easing: 'ease-out', fill: /** @type {const} */ ('forwards') };
const deleteGap = 160;
const deleteSlide = { duration: 320, easing: 'cubic-bezier(.2,.8,.2,1)', fill: /** @type {const} */ ('both') };
// A tab opens when a dragged task is held over it for about half a second.
const tabHold = 550;
const lift = 'scale(1.04)';
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const fromHTML = html => {
  const template = document.createElement('template');
  template.innerHTML = html;
  return /** @type {HTMLElement} */ (template.content.firstElementChild);
};

/** @param {HTMLElement | null} root */
export function startLandingDemo(root) {
  if (!root) return;
  const board = /** @type {HTMLElement} */ (root.querySelector('.landing-demo-board'));
  const tabs = [...root.querySelectorAll('[data-demo-category]')];
  let categories = sampleBoard();
  let current = 0;

  // The board holds still while the tab is hidden or a panel such as Sign in is open over it, so the visitor comes
  // back to it where they left it.
  const whilePaused = async () => {
    while (root.isConnected && (document.hidden || document.querySelector('dialog[open]'))) await sleep(250);
  };
  const lists = () => categories[current];
  const listElement = index => /** @type {HTMLElement} */ (board.querySelector(`[data-demo-list="${index}"]`));

  function showCategory(index, slide = false) {
    const direction = Math.sign(index - current) || 1;
    current = index;
    tabs.forEach((tab, i) => tab.toggleAttribute('data-current', i === index));
    board.innerHTML = lists().map(listHTML).join('');
    if (slide) board.animate({ opacity: [.4, 1], translate: [`${direction * 14}px 0`, '0 0'] }, switchTiming);
  }

  // The demo hovers a task for a moment before ticking it, like a pointer would, then files it under Completed.
  async function tick(listIndex, position) {
    const section = listElement(listIndex);
    const row = section?.querySelectorAll('.landing-demo-task:not(.landing-demo-draft)')[position];
    if (!row) return;
    row.classList.add('pressing');
    await sleep(350);
    row.classList.remove('pressing');
    const list = lists()[listIndex];
    list.tasks = list.tasks.filter(task => task.id !== Number(row.dataset.demoTask));
    list.done++;
    // The board's completion: the box presses and pops, then the tick draws as the ripple and sparks start.
    row.classList.add('done', 'completing');
    await sleep(600);
    if (!row.isConnected) return;
    await moveRow(row, [shownRow, hiddenRow(row.offsetHeight)]);
    row.remove();
    const counter = section.querySelector('.landing-demo-completed');
    counter.hidden = false;
    counter.querySelector('span').textContent = p.completed(list.done);
  }

  // The demo deletes a task the way the board does: it is swiped away with its highlight as it fades, leaves its space
  // empty for a moment, and then the tasks below slide up.
  async function deleteTask(listIndex, position) {
    const row = listElement(listIndex)?.querySelectorAll('.landing-demo-task:not(.landing-demo-draft)')[position];
    if (!row) return;
    row.classList.add('pressing');
    await sleep(500);
    const swipe = getComputedStyle(row).direction === 'rtl' ? '-28px 0' : '28px 0';
    await row.animate({ opacity: [1, 0], translate: ['0 0', swipe] }, deleteFade).finished.catch(() => {});
    await sleep(deleteGap);
    const list = lists()[listIndex];
    list.tasks = list.tasks.filter(task => task.id !== Number(row.dataset.demoTask));
    if (!row.isConnected) return;
    await moveRow(row, [shownRow, hiddenRow(row.offsetHeight)], deleteSlide);
    row.remove();
  }

  // The demo picks a task up, carries it onto another category's tab, waits there until the category opens, and drops
  // the task at the top of one of its lists. The floating card sits on the frame, so it stays while the board changes.
  async function carryToCategory(listIndex, position, categoryIndex, targetIndex) {
    const row = listElement(listIndex)?.querySelectorAll('.landing-demo-task:not(.landing-demo-draft)')[position];
    const tab = tabs[categoryIndex];
    if (!row || !tab) return;
    row.classList.add('pressing');
    await sleep(350);
    const shot = /** @type {HTMLElement} */ (root.querySelector('.landing-shot'));
    const ghost = /** @type {HTMLElement} */ (row.cloneNode(true));
    ghost.classList.replace('pressing', 'landing-demo-ghost');
    ghost.style.width = `${row.offsetWidth}px`;
    shot.append(ghost);
    // Positions are measured on screen, then turned into the card's own pixels, which zoom can make larger.
    const scale = ghost.getBoundingClientRect().width / ghost.offsetWidth || 1;
    const spot = (element, x = 0, y = 0) => {
      const frame = shot.getBoundingClientRect(), box = element.getBoundingClientRect();
      return `translate(${(box.left - frame.left) / scale + x}px, ${(box.top - frame.top) / scale + y}px)`;
    };
    const glide = async (from, to, duration, easing = 'cubic-bezier(.4,0,.2,1)') => {
      await ghost.animate({ transform: [from, to] }, { duration, easing, fill: 'forwards' }).finished.catch(() => {});
      ghost.style.transform = to;
    };
    const start = spot(row);
    row.classList.remove('pressing');
    row.classList.add('landing-demo-slot');
    await glide(start, `${start} ${lift}`, 120);
    // The card hangs just under the tab, held by its top corner, so the tab stays in sight as it lights up.
    const overTab = `${spot(tab, tab.offsetWidth / 2 - 20, tab.offsetHeight - 10)} ${lift}`;
    await glide(`${start} ${lift}`, overTab, 700);
    tab.classList.add('landing-demo-drop-target');
    await sleep(tabHold);
    await whilePaused();
    const list = lists()[listIndex];
    const task = list.tasks.find(item => item.id === Number(row.dataset.demoTask));
    list.tasks = list.tasks.filter(item => item !== task);
    tab.classList.remove('landing-demo-drop-target');
    showCategory(categoryIndex, true);
    const slot = fromHTML(taskHTML(task));
    slot.classList.add('landing-demo-slot');
    listElement(targetIndex).querySelector('ul').prepend(slot);
    await sleep(250);
    void moveRow(slot, [hiddenRow(slot.offsetHeight), shownRow]);
    await glide(overTab, `${spot(slot)} ${lift}`, 520);
    await glide(`${spot(slot)} ${lift}`, spot(slot), 160);
    ghost.remove();
    slot.classList.remove('landing-demo-slot');
    categories[categoryIndex][targetIndex].tasks.unshift(task);
  }

  // A new task typed into the top of a list, behind a block cursor.
  async function typeTask(listIndex, title) {
    const row = fromHTML(`<li class="landing-demo-task landing-demo-draft">
      <span class="landing-demo-box"></span><span class="landing-demo-title landing-demo-typing"></span>
    </li>`);
    listElement(listIndex).querySelector('ul').prepend(row);
    void moveRow(row, [hiddenRow(row.offsetHeight), shownRow]);
    const text = row.querySelector('.landing-demo-typing');
    for (const character of title) {
      await sleep(45 + Math.random() * 60);
      await whilePaused();
      if (!row.isConnected) return;
      text.textContent += character;
    }
    await sleep(350);
    if (!row.isConnected) return;
    const task = { id: ++lastId, title };
    lists()[listIndex].tasks.unshift(task);
    // It lands as a new task does on the board: its box springs and its highlight settles.
    const added = fromHTML(taskHTML(task));
    added.classList.add('added');
    row.replaceWith(added);
  }

  async function play() {
    const [first, second] = t.landingDemo.typed;
    const steps = [
      [1200, () => typeTask(0, first)],
      [600, () => tick(0, 3)],
      [500, () => tick(1, 0)],
      [900, () => carryToCategory(0, 2, 2, 0)],
      [1100, () => typeTask(0, second)],
      [500, () => tick(1, 1)],
      [1500, () => showCategory(1, true)],
      [900, () => deleteTask(0, 1)],
      [700, () => tick(0, 0)],
      [2400, () => { categories = sampleBoard(); showCategory(0, true); }],
    ];
    for (;;) {
      for (const [delay, step] of steps) {
        await sleep(delay);
        await whilePaused();
        if (!root.isConnected) return;
        await step();
      }
    }
  }

  showCategory(0);
  // With reduced motion the board stays still.
  if (!matchMedia('(prefers-reduced-motion: reduce)').matches) void play();
}

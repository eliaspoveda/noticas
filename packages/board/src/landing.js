import { copy as t, phrases as p, escapeHTML as e } from './text.js';
import { part } from './dom.js';
import { icon } from './icons.js';
import { CLEARED_LENGTH, CLEARED_PAUSE, playDemoSound, wakeDemoSounds } from './sounds.js';
import { ease, easeMove, prefersReducedMotion } from './motion.js';

// Returning visitors look for Sign in in the top corner, beside the way to the apps and the theme picker; the page
// itself invites newcomers to create an account. The copy the build writes for pages without scripts leaves buttons
// out, as they need scripts.
export const landingHeaderHTML = ({ signIn = true } = {}) => `<header class="landing-header">
  <p class="signin-brand"><img src="./favicon.svg#brand" alt="" width="28" height="28"> Noticas</p>
  <nav class="landing-nav">
    ${signIn ? `<button type="button" class="text-button landing-theme" data-open-appearance aria-haspopup="dialog" aria-label="${t.appearance}">${icon('palette')}<span>${t.themes}</span></button>` : ''}
    <a class="landing-get-app" href="./download">${icon('download')}${t.getTheApp}</a>
    ${signIn ? `<button type="button" class="text-button landing-sign-in" data-landing="sign-in">${t.signIn}</button>` : ''}
  </nav>
</header>`;

// The headline's highlighted word is typed out in turn as private, beautiful and fun, behind the block cursor the
// sample board types with. Screen readers hear the whole sentence once instead of the letters changing.
export const landingIntroHTML = () => {
  const [before, highlight, after] = t.landingHeadline;
  return `<div class="landing-intro">
  <h1 class="landing-headline"><span class="sr-only">${t.landingHeadlineText}</span><span aria-hidden="true">${before}<em>${highlight}</em>${after.replace('\n', '<br>')}</span></h1>
  <ul class="landing-points">${t.landingPoints.map(point => `<li>${icon('check')}<strong>${point}</strong></li>`).join('')}</ul>
</div>`;
};

// How long each word stays, and how fast it is erased and typed, a little unevenly, as a person would.
const wordHold = 2600;

/** Waits without polling while the tab is hidden or a modal dialog is open. @param {Element | null} node @returns {Promise<void>} */
function waitWhilePaused(node) {
  if (!node?.isConnected || (!document.hidden && !document.querySelector('dialog[open]'))) {
    return Promise.resolve();
  }
  return new Promise(resolve => {
    let openDialog = document.querySelector('dialog[open]');
    /** @type {MutationObserver | null} */
    let dialogAttrObserver = null;
    const unwatchDialog = () => {
      openDialog?.removeEventListener('close', check);
      dialogAttrObserver?.disconnect();
      dialogAttrObserver = null;
    };
    const watchDialog = (/** @type {Element | null} */ dialog) => {
      openDialog = dialog;
      if (!dialog) return;
      dialog.addEventListener('close', check);
      if (typeof MutationObserver === 'function') {
        dialogAttrObserver = new MutationObserver(check);
        dialogAttrObserver.observe(dialog, { attributes: true, attributeFilter: ['open'] });
      }
    };
    const cleanup = () => {
      document.removeEventListener('visibilitychange', check);
      unwatchDialog();
    };
    const check = () => {
      if (!node.isConnected) { cleanup(); resolve(); return; }
      const currentDialog = document.querySelector('dialog[open]');
      if (currentDialog !== openDialog) {
        unwatchDialog();
        watchDialog(currentDialog);
      }
      if (!document.hidden && !openDialog) { cleanup(); resolve(); }
    };
    document.addEventListener('visibilitychange', check);
    watchDialog(openDialog);
  });
}

// While the sample board plays, the headline holds still so the two don't compete for the eye: a word being erased or
// typed is finished first, and the cursor goes once it rests. When the board is paused, the words turn again.
/**
 * @param {HTMLElement | null} headline
 * @returns {(held: boolean) => void} Holds the headline on its word, or lets it turn again.
 */
export function startLandingHeadline(headline) {
  const word = headline?.querySelector('em');
  // With reduced motion the headline stays on its first word.
  if (!headline || !word || prefersReducedMotion()) return () => {};
  let held = false;
  let release = () => {};
  const sleep = (/** @type {number} */ ms) => new Promise(resolve => setTimeout(resolve, ms));
  // It holds still while the tab is hidden or a panel such as Sign in is open.
  const whilePaused = () => waitWhilePaused(headline);
  headline.classList.add('landing-headline-typing');
  void (async () => {
    for (let index = 1; ; index++) {
      await sleep(wordHold);
      await whilePaused();
      if (!headline.isConnected) return;
      if (held) {
        headline.classList.remove('landing-headline-typing');
        await /** @type {Promise<void>} */ (new Promise(resolve => { release = resolve; }));
        headline.classList.add('landing-headline-typing');
        // The word that was showing stays a full turn before it changes.
        index--;
        continue;
      }
      while (word.textContent) {
        word.textContent = word.textContent.slice(0, -1);
        await sleep(40 + Math.random() * 30);
      }
      await sleep(280);
      for (const character of t.landingWords[index % t.landingWords.length]) {
        if (!headline.isConnected) return;
        word.textContent += character;
        await sleep(70 + Math.random() * 60);
      }
    }
  })();
  return next => {
    held = next;
    if (!held) release();
  };
}

// The Android app's first screen. People get here after choosing the app in the store, so it doesn't pitch the
// product: the brand sits in the middle and the two ways in sit at the bottom, within reach of a thumb.
export const androidLandingHTML = () => {
  const [before, highlight, after] = t.landingHeadline;
  return `<div class="android-landing">
  <div class="android-landing-brand">
    <img src="./favicon.svg#brand" alt="" width="72" height="72">
    <h1>Noticas</h1>
    <p>${before}<em>${highlight}</em>${after.replace('\n', ' ')}</p>
  </div>
  <div class="android-landing-actions">
    <button type="button" class="primary-button is-solid" data-landing="create">${t.createAccount}</button>
    <button type="button" class="secondary-button" data-landing="sign-in">${t.signIn}</button>
  </div>
</div>`;
};

// The sample board's frame: its sidebar with the first category open, and that category's lists.
const sampleShotHTML = (lists = '') => `<div class="landing-shot" role="img" aria-label="${t.landingDemo.label}">
  <div class="landing-demo-sidebar">
    <div class="landing-demo-tabs">${t.landingDemo.categories.map(({ name, icon: symbol }, index) =>
      `<span class="landing-demo-tab" data-demo-category="${index}"${index ? '' : ' data-current'}>${icon(symbol)}<span>${e(name)}</span></span>`).join('')}
    </div>
    <span class="landing-demo-tool">${icon('search')}<span>${t.searchPlaceholder}</span></span>
    <span class="landing-demo-tool">${icon('gear')}<span>${t.settings}</span></span>
  </div>
  <div class="landing-demo-board">${lists}</div>
</div>`;

// A small board drawn from the theme's colours, so it matches whichever theme is on, laid out as the desktop board is:
// the categories in a sidebar on the left, and each list a header over its cards. Beside its task lists sits a notes
// list, so visitors see that Noticas keeps notes too. It plays itself, adding,
// completing and deleting tasks, switching categories, selecting two tasks and carrying them onto another category's
// row in the sidebar, and clearing a list in a quick run. It is a picture of the board, not one to use: it can do far less than the
// real board, so visitors only watch it. Under it are its two controls, outside the picture where they read as
// controls: Play, as the board waits still until the visitor asks for it, since a page that moves or makes noise
// unasked is unwelcome, and a button to turn the board's sounds off. Sound starts on: nothing plays before Play, and
// that click is also what lets the browser start audio.
export const landingDemoHTML = () => `<div class="landing-demo">
  ${sampleShotHTML()}
  <div class="landing-demo-controls">
    <button type="button" class="secondary-button landing-demo-play">${icon('play')}<span>${t.landingDemo.play}</span></button>
    <button type="button" class="secondary-button landing-demo-sound" aria-label="${t.landingDemo.soundOffName}">${icon('sound')}<span>${t.landingDemo.soundOff}</span></button>
  </div>
</div>`;

/**
 * @typedef {{ id: number, title: string, parent?: number }} SampleTask
 * @typedef {{ title: string, text: string }} SampleNote
 * @typedef {{ name: string, done: number, notes: SampleNote[], tasks: SampleTask[] }} SampleList
 * @typedef {{ name: string, tasks?: (string | { title: string, subtasks: string[] })[], notes?: SampleNote[], done?: number }} SampleListContent
 */

let lastId = 0;
// A task with subtasks is followed by its open ones. A list's `notes` come after its tasks.
/** @returns {SampleList[][]} */
const sampleBoard = () => t.landingDemo.categories.map(({ lists }) => /** @type {SampleListContent[]} */ (lists).map(({ name, tasks = [], notes = [], done = 0 }) => ({
  name, done, notes, tasks: tasks.flatMap(item => {
    if (typeof item === 'string') return [{ id: ++lastId, title: item }];
    const parent = { id: ++lastId, title: item.title };
    return [parent, ...item.subtasks.map(title => ({ id: ++lastId, title, parent: parent.id }))];
  }),
})));

const taskHTML = (/** @type {SampleTask} */ task) => `<li class="landing-demo-task${task.parent ? ' landing-demo-subtask' : ''}" data-demo-task="${task.id}"${task.parent ? ` data-parent="${task.parent}"` : ''}>
  <span class="landing-demo-box">${icon('check')}</span><span class="landing-demo-title">${e(task.title)}</span>
</li>`;

// A note shows its title and the start of its text on a card of its own, as on the board.
const noteHTML = (/** @type {SampleNote} */ note) => `<li class="landing-demo-note"><h4>${e(note.title)}</h4><p>${e(note.text)}</p></li>`;

// As on the board, one button adds to a list, whether a task or a note.
const listHTML = (/** @type {SampleList} */ list, /** @type {number} */ index) => `<section class="landing-demo-list" data-demo-list="${index}">
  <header><h3>${e(list.name)}</h3>${icon('dots')}</header>
  <p class="landing-demo-add">${icon('plus')}<span>${t.addItem}</span></p>
  <ul class="landing-demo-tasks">${list.tasks.map(taskHTML).join('')}</ul>
  ${list.notes.length ? `<ul class="landing-demo-notes">${list.notes.map(noteHTML).join('')}</ul>` : ''}
  <p class="landing-demo-completed"${list.done ? '' : ' hidden'}>${icon('chevron-right')}<span>${p.completed(list.done)}</span></p>
</section>`;

// The sample board standing still, as the welcome screen shows it under the themes.
export const sampleBoardHTML = () => `<div class="landing-demo">
  ${sampleShotHTML(sampleBoard()[0].map(listHTML).join(''))}
</div>`;

// The real board's timings, so the sample moves the same way: smooth easing that settles without overshoot or bounce.
const switchTiming = { duration: 180, easing: ease };
const rowTiming = { duration: 260, easing: easeMove, fill: /** @type {const} */ ('both') };
// A row's space and its clip change at the same rate, so the rows around it glide instead of jumping. Heights come from
// offsetHeight, in the row's own pixels: on large screens the board is zoomed, and a zoomed measurement would be zoomed
// again as a margin, carrying the rows past their place.
const shownRow = { marginBlockEnd: '0px', clipPath: 'inset(0)' };
const hiddenRow = (/** @type {number} */ height) => ({ marginBlockEnd: `-${height}px`, clipPath: 'inset(0 0 100%)' });
/** @param {HTMLElement} row @param {Keyframe[]} frames @param {KeyframeAnimationOptions} [timing] */
const moveRow = (row, frames, timing = rowTiming) => row.animate(frames, timing).finished.catch(() => {});
// A deleted task is swiped toward the end of the line as it fades, its space stays empty for a moment, and then the
// tasks below slide up into it.
const deleteFade = { duration: 220, easing: 'ease-out', fill: /** @type {const} */ ('forwards') };
const deleteGap = 160;
const deleteSlide = { duration: 320, easing: ease, fill: /** @type {const} */ ('both') };
// A tab opens when a dragged task is held over it for about half a second, and blinks as it opens.
const tabHold = 550;
const tabBlink = 480;
const lift = 'scale(1)';
// Each task stacked behind the carried one sits this much further down and to the side.
const stackStep = 12;
// Tasks completed in a quick run stay ticked in place until the run has paused this long.
const runHold = 1000;
// The board's spacing of a ticked parent's subtasks as they tick in turn.
const cascadeStep = 70;
const fromHTML = (/** @type {string} */ html) => {
  const template = document.createElement('template');
  template.innerHTML = html;
  return /** @type {HTMLElement} */ (template.content.firstElementChild);
};

/**
 * @param {HTMLElement | null} root
 * @param {(playing: boolean) => void} [onPlay] Told when the board starts or stops playing.
 */
export function startLandingDemo(root, onPlay = () => {}) {
  if (root) playLandingDemo(root, onPlay);
}

/** @param {HTMLElement} root @param {(playing: boolean) => void} onPlay */
function playLandingDemo(root, onPlay) {
  const board = /** @type {HTMLElement} */ (root.querySelector('.landing-demo-board'));
  const tabs = /** @type {HTMLElement[]} */ ([...root.querySelectorAll('[data-demo-category]')]);
  const shot = /** @type {HTMLElement} */ (root.querySelector('.landing-shot'));
  const playSwitch = /** @type {HTMLButtonElement} */ (root.querySelector('.landing-demo-play'));
  const soundSwitch = /** @type {HTMLButtonElement} */ (root.querySelector('.landing-demo-sound'));

  // The board's own clock, which stands still while it is paused: every wait in the script runs on it, and pausing
  // also holds the motions on screen where they are, so Play carries on from the very moment Pause stopped it.
  let playing = false;
  /** @typedef {{ left: number, resolve: () => void, from: number, timer?: ReturnType<typeof setTimeout> }} Wait */
  /** @type {Set<Wait>} */
  const waits = new Set();
  const arm = (/** @type {Wait} */ entry) => {
    entry.from = performance.now();
    entry.timer = setTimeout(() => { waits.delete(entry); entry.resolve(); }, entry.left);
  };
  /** @param {number} ms @returns {Promise<void>} */
  const sleep = ms => new Promise(resolve => {
    /** @type {Wait} */
    const entry = { left: ms, resolve, from: 0 };
    waits.add(entry);
    if (playing) arm(entry);
  });
  const later = (/** @type {() => void} */ callback, /** @type {number} */ ms) => void sleep(ms).then(callback);
  /** @type {Animation[]} */
  let held = [];
  /** @param {boolean} next */
  function setPlaying(next) {
    playing = next;
    onPlay(playing);
    part(playSwitch, 'svg').outerHTML = icon(playing ? 'pause' : 'play');
    part(playSwitch, 'span').textContent = playing ? t.landingDemo.pause : t.landingDemo.play;
    if (playing) {
      for (const entry of waits) arm(entry);
      held.forEach(animation => animation.play());
      held = [];
      return;
    }
    for (const entry of waits) {
      clearTimeout(entry.timer);
      entry.left -= performance.now() - entry.from;
    }
    held = shot.getAnimations({ subtree: true }).filter(animation => animation.playState === 'running');
    held.forEach(animation => animation.pause());
  }
  playSwitch.addEventListener('click', () => {
    setPlaying(!playing);
    // Browsers only let audio start inside a click, and the first sound comes a moment after Play.
    if (playing && soundOn) wakeDemoSounds();
  });
  let categories = sampleBoard();
  let current = 0;
  let soundOn = true;
  /** @param {Parameters<typeof playDemoSound>[0]} name @param {number} [delay] */
  const sound = (name, delay = 0) => { if (soundOn && root.isConnected) playDemoSound(name, delay); };
  soundSwitch.addEventListener('click', () => {
    soundOn = !soundOn;
    part(soundSwitch, 'svg').outerHTML = icon(soundOn ? 'sound' : 'sound-off');
    part(soundSwitch, 'span').textContent = soundOn ? t.landingDemo.soundOff : t.landingDemo.soundOn;
    soundSwitch.setAttribute('aria-label', soundOn ? t.landingDemo.soundOffName : t.landingDemo.soundOnName);
    // A click says the sound is on, and wakes the audio while the browser allows it.
    sound('drop');
  });

  // The board holds still while the tab is hidden or a panel such as Sign in is open over it, so the visitor comes
  // back to it where they left it.
  const whilePaused = () => waitWhilePaused(root);
  const lists = () => categories[current];
  const listElement = (/** @type {number} */ index) => /** @type {HTMLElement} */ (board.querySelector(`[data-demo-list="${index}"]`));

  /** @param {number} index @param {boolean} [slide] */
  function showCategory(index, slide = false) {
    const direction = Math.sign(index - current) || 1;
    current = index;
    tabs.forEach((tab, i) => tab.toggleAttribute('data-current', i === index));
    board.innerHTML = lists().map(listHTML).join('');
    if (slide) board.animate({ opacity: [.4, 1], translate: [`${direction * 14}px 0`, '0 0'] }, switchTiming);
  }

  const rowsOf = (/** @type {number} */ listIndex) => /** @type {HTMLElement[]} */ (
    [...(listElement(listIndex)?.querySelectorAll('.landing-demo-task:not(.landing-demo-draft)') ?? [])]);

  // The demo hovers each task for a moment before ticking it, like a pointer would, then files them under Completed.
  // Several ticked one after another are a quick run, as on the board: each rings a step higher, they stay ticked in
  // place, so the next box is still under the pointer, and move to Completed together once the run pauses. Ticking a
  // parent completes its open subtasks too: they tick in turn from the top, each a step up the scale, and move with
  // it. Ticking the last open task in the list celebrates the cleared list, as on the board: the tick and its ring
  // first, then a rising run of notes and a light across the list, and the rows move to Completed once it has faded.
  /** @param {number} listIndex @param {number[]} positions */
  async function tick(listIndex, ...positions) {
    const section = listElement(listIndex);
    const all = rowsOf(listIndex);
    const rows = positions.map(position => all[position]).filter(Boolean);
    if (!rows.length) return;
    const list = lists()[listIndex];
    const rowFor = (/** @type {number} */ id) => /** @type {HTMLElement} */ (section.querySelector(`[data-demo-task="${id}"]`));
    const moving = [...rows];
    let lastTick = 0;
    for (const [index, row] of rows.entries()) {
      if (index) await sleep(150);
      row.classList.add('pressing');
      await sleep(index ? 250 : 350);
      row.classList.remove('pressing');
      const task = list.tasks.find(item => item.id === Number(row.dataset.demoTask));
      list.tasks = list.tasks.filter(item => item !== task);
      list.done++;
      // The board's completion: the box presses and pops, then the tick draws as the ripple and sparks start.
      row.classList.add('done', 'completing');
      const subtasks = task ? list.tasks.filter(item => item.parent === task.id) : [];
      list.tasks = list.tasks.filter(item => !subtasks.includes(item));
      list.done += subtasks.length;
      const cleared = !list.tasks.length;
      sound('complete');
      lastTick = 0;
      for (const [at, subtask] of subtasks.entries()) {
        const subtaskRow = rowFor(subtask.id);
        if (!subtaskRow || moving.includes(subtaskRow)) continue;
        lastTick = (at + 1) * cascadeStep;
        moving.push(subtaskRow);
        sound('chime', lastTick);
        later(() => subtaskRow.classList.add('done', 'completing'), lastTick);
      }
      if (cleared) {
        sound('clearedRun', lastTick + CLEARED_PAUSE);
        later(() => section.classList.add('cleared'), lastTick + CLEARED_PAUSE);
      }
    }
    const celebration = list.tasks.length ? 0 : lastTick + CLEARED_PAUSE + CLEARED_LENGTH;
    await sleep(Math.max(600 + lastTick, moving.length > 1 ? runHold : 0, celebration));
    if (!section.isConnected) return;
    await Promise.all(moving.map(row => moveRow(row, [shownRow, hiddenRow(row.offsetHeight)])));
    moving.forEach(row => row.remove());
    const counter = part(section, '.landing-demo-completed');
    counter.hidden = false;
    part(counter, 'span').textContent = p.completed(list.done);
  }

  // Ctrl-clicking tasks picks them out with an accent highlight, ready to be carried together.
  /** @param {number} listIndex @param {number[]} positions */
  async function select(listIndex, ...positions) {
    const all = rowsOf(listIndex);
    for (const position of positions) {
      const row = all[position];
      if (!row) continue;
      row.classList.add('pressing');
      await sleep(320);
      row.classList.replace('pressing', 'selected');
      await sleep(260);
    }
  }

  // The demo deletes a task the way the board does: it is swiped away with its highlight as it fades, leaves its space
  // empty for a moment, and then the tasks below slide up.
  /** @param {number} listIndex @param {number} position */
  async function deleteTask(listIndex, position) {
    const row = rowsOf(listIndex)[position];
    if (!row) return;
    row.classList.add('pressing');
    await sleep(500);
    sound('delete');
    const swipe = getComputedStyle(row).direction === 'rtl' ? '-28px 0' : '28px 0';
    await row.animate({ opacity: [1, 0], translate: ['0 0', swipe] }, deleteFade).finished.catch(() => {});
    await sleep(deleteGap);
    const list = lists()[listIndex];
    list.tasks = list.tasks.filter(task => task.id !== Number(row.dataset.demoTask));
    if (!row.isConnected) return;
    await moveRow(row, [shownRow, hiddenRow(row.offsetHeight)], deleteSlide);
    row.remove();
  }

  // The demo picks up the selected tasks, carries them as a stack onto another category's tab, waits there until the
  // category opens, and drops them at the top of one of its lists in their board order. The floating stack sits on the
  // frame, so it stays while the board changes.
  /** @param {number} listIndex @param {number} categoryIndex @param {number} targetIndex */
  async function carryToCategory(listIndex, categoryIndex, targetIndex) {
    const rows = rowsOf(listIndex).filter(row => row.classList.contains('selected'));
    const [row, ...followers] = rows;
    const tab = tabs[categoryIndex];
    if (!row || !tab) return;
    row.classList.add('pressing');
    await sleep(350);
    const copy = (/** @type {HTMLElement} */ item) => {
      const ghost = /** @type {HTMLElement} */ (item.cloneNode(true));
      ghost.classList.remove('pressing', 'selected');
      ghost.classList.add('landing-demo-ghost');
      return ghost;
    };
    const carrier = document.createElement('div');
    carrier.className = 'landing-demo-carry';
    carrier.style.width = `${row.offsetWidth}px`;
    const leader = copy(row);
    // The card says how many tasks it carries.
    if (followers.length) leader.insertAdjacentHTML('beforeend', `<span class="landing-demo-count">${rows.length}</span>`);
    carrier.append(leader);
    shot.append(carrier);
    // Positions are measured on screen, then turned into the card's own pixels, which zoom can make larger.
    const scale = carrier.getBoundingClientRect().width / carrier.offsetWidth || 1;
    const offset = (/** @type {Element} */ element) => {
      const frame = shot.getBoundingClientRect(), box = element.getBoundingClientRect();
      return [(box.left - frame.left) / scale, (box.top - frame.top) / scale];
    };
    const spot = (/** @type {Element} */ element, x = 0, y = 0) => {
      const [left, top] = offset(element);
      return `translate(${left + x}px, ${top + y}px)`;
    };
    /** @param {string} from @param {string} to @param {number} duration @param {string} [easing] */
    const glide = async (from, to, duration, easing = easeMove) => {
      await carrier.animate({ transform: [from, to] }, { duration, easing, fill: 'forwards' }).finished.catch(() => {});
      carrier.style.transform = to;
    };
    const start = spot(row);
    carrier.style.transform = start;
    row.classList.remove('pressing', 'selected');
    row.classList.add('landing-demo-slot');
    // The other selected tasks leave their places, so the tasks around them close up, and fly to a stack behind the card.
    const [rowLeft, rowTop] = offset(row);
    const stack = followers.map((follower, index) => {
      const ghost = copy(follower);
      ghost.classList.add('landing-demo-follower');
      const step = stackStep * Math.min(index + 1, 3);
      const [left, top] = offset(follower);
      ghost.style.translate = `${step}px ${step}px`;
      carrier.append(ghost);
      ghost.animate({ translate: [`${left - rowLeft}px ${top - rowTop}px`, `${step}px ${step}px`] },
        { duration: 280, delay: 30 * index, easing: switchTiming.easing, fill: 'backwards' });
      follower.classList.remove('selected');
      follower.classList.add('landing-demo-slot');
      void moveRow(follower, [shownRow, hiddenRow(follower.offsetHeight)]).then(() => follower.remove());
      return ghost;
    });
    await glide(start, `${start} ${lift}`, 120);
    await sleep(followers.length ? 220 : 0);
    // The card hangs from the end of the category's row by its top corner, so the row's name stays in sight as it
    // lights up.
    const overTab = `${spot(tab, tab.offsetWidth - 16, tab.offsetHeight / 2)} ${lift}`;
    await glide(`${start} ${lift}`, overTab, 700);
    tab.classList.add('landing-demo-drop-target');
    await sleep(tabHold);
    await whilePaused();
    const list = lists()[listIndex];
    const ids = new Set(rows.map(item => Number(item.dataset.demoTask)));
    const moved = list.tasks.filter(item => ids.has(item.id));
    list.tasks = list.tasks.filter(item => !ids.has(item.id));
    // The tab blinks its highlight twice as the category opens, then shows as the open one.
    tab.classList.replace('landing-demo-drop-target', 'landing-demo-opened');
    later(() => tab.classList.remove('landing-demo-opened'), tabBlink);
    showCategory(categoryIndex, true);
    const slots = moved.map(task => {
      const slot = fromHTML(taskHTML(task));
      slot.classList.add('landing-demo-slot');
      return slot;
    });
    part(listElement(targetIndex), 'ul').prepend(...slots);
    await sleep(250);
    slots.forEach(slot => void moveRow(slot, [hiddenRow(slot.offsetHeight), shownRow]));
    await glide(overTab, `${spot(slots[0])} ${lift}`, 520);
    // The stack lands with the card and fades as the tasks appear in their places.
    for (const ghost of stack) ghost.animate({ opacity: [1, 0] }, { duration: 160, fill: 'forwards' });
    await glide(`${spot(slots[0])} ${lift}`, spot(slots[0]), 160);
    sound('drop');
    carrier.remove();
    slots.forEach(slot => slot.classList.remove('landing-demo-slot'));
    categories[categoryIndex][targetIndex].tasks.unshift(...moved);
  }

  // A new task typed into the top of a list, behind a block cursor.
  /** @param {number} listIndex @param {string} title */
  async function typeTask(listIndex, title) {
    const row = fromHTML(`<li class="landing-demo-task landing-demo-draft">
      <span class="landing-demo-box"></span><span class="landing-demo-title landing-demo-typing"></span>
    </li>`);
    part(listElement(listIndex), 'ul').prepend(row);
    void moveRow(row, [hiddenRow(row.offsetHeight), shownRow]);
    const text = part(row, '.landing-demo-typing');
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
    sound('add');
  }

  // At the end of a round the board fades out, is set back to how it began, and fades in on the first category, so the
  // next round starts from a calm board instead of jumping.
  async function restart() {
    const parts = [board, part(root, '.landing-demo-tabs')];
    const fade = (/** @type {number[]} */ keyframes, /** @type {KeyframeAnimationOptions} */ timing) => parts.map(each => each.animate({ opacity: keyframes }, { ...timing, fill: 'forwards' }));
    const out = fade([1, 0], { duration: 360, easing: 'ease-in' });
    await Promise.all(out.map(animation => animation.finished.catch(() => {})));
    categories = sampleBoard();
    showCategory(0);
    const back = fade([0, 1], { duration: 480, easing: 'ease-out' });
    await Promise.all(back.map(animation => animation.finished.catch(() => {})));
    [...out, ...back].forEach(animation => animation.cancel());
  }

  async function loop() {
    const [first, second] = t.landingDemo.typed;
    // Each sound the board makes comes up once: adding, completing a parent with its open subtasks, carrying tasks to
    // another category, deleting, and a quick run of completions climbing the scale until the list is cleared.
    /** @type {[delay: number, step: () => void | Promise<void>][]} */
    const steps = [
      [1200, () => typeTask(0, first)],
      [600, () => tick(0, 2)],
      [800, () => select(0, 1, 2)],
      [300, () => carryToCategory(0, 2, 0)],
      [1100, () => typeTask(0, second)],
      [700, () => deleteTask(1, 2)],
      [1500, () => showCategory(1, true)],
      [900, () => tick(0, 0, 1, 2, 3)],
      [2800, restart],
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
  // The script starts at once on the stopped clock, so the board holds its first frame until Play. Since it only moves
  // when asked, it plays for visitors who prefer reduced motion too.
  void loop();
}

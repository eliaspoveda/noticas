// Randomised merge test: two devices make random edits from a shared base, and the merge must
// keep rules that hold for every history. Failures print the seed so the case can be replayed.
import test from 'node:test';
import assert from 'node:assert/strict';
import { validateState } from '../../core/src/model.js';
import { mergeWorkspace } from '../../core/src/workspace-merge.js';
import { listIds, scenario, stored, taskIds, tasks } from './merge-fuzz-scenario.mjs';

const TRIALS = Number(process.env.MERGE_FUZZ_TRIALS ?? 400);
const FIRST_SEED = Number(process.env.MERGE_FUZZ_SEED ?? 1);

// Answers every question the same way, following up if an answer raises new questions.
function resolveAll(base, device, cloud, choice) {
  const choices = new Map();
  for (let round = 0; round < 10; round++) {
    const result = mergeWorkspace(base, device, cloud, choices);
    if (!result.issues) return result;
    for (const issue of result.issues) choices.set(issue.id, typeof choice === 'function' ? choice(issue) : choice);
  }
  throw new Error('Questions kept coming after ten rounds of answers.');
}

// An empty result means the changes cannot be combined safely, so sync asks which whole
// workspace to keep and saves the other as a recovery copy. Nothing is lost.
function checkResult(result, label, stats) {
  if (result.limit) return;
  if (!result.workspace && !result.issues && Object.keys(result).length === 0) {
    stats.wholeSide.push(label.split(' ')[1]);
    return;
  }
  assert.ok(result.workspace, `${label}: expected a workspace, issues or a limit`);
  assert.equal(validateState(result.workspace), true, `${label}: merged workspace is invalid`);
}

function checkNothingLost(base, device, cloud, merged, label) {
  const baseTasks = taskIds(base);
  const [deviceTasks, cloudTasks, mergedTasks] = [device, cloud, merged].map(taskIds);
  const [deviceLists, cloudLists] = [device, cloud].map(listIds);
  const listOf = (workspace, taskId) => tasks(workspace).find(({ task }) => task.id === taskId)?.list.id;
  for (const id of new Set([...deviceTasks, ...cloudTasks])) {
    const inBoth = deviceTasks.has(id) && cloudTasks.has(id);
    const newOnDevice = !baseTasks.has(id) && deviceTasks.has(id);
    const newInCloud = !baseTasks.has(id) && cloudTasks.has(id);
    // A new task survives unless the other side deleted the list it lives in.
    const listSurvives = newOnDevice ? cloudLists.has(listOf(device, id)) || !listIds(base).has(listOf(device, id))
      : newInCloud ? deviceLists.has(listOf(cloud, id)) || !listIds(base).has(listOf(cloud, id)) : true;
    if ((inBoth || newOnDevice || newInCloud) && listSurvives) {
      assert.ok(mergedTasks.has(id), `${label}: task ${id} was lost`);
    }
  }
}

// Run once with task lists only, and once with lists that also change between tasks and notes.
for (const notes of [false, true]) test(`random edit histories${notes ? ' with notes lists' : ''} merge without losing or duplicating tasks (${TRIALS} trials)`, () => {
  const stats = { merged: 0, questions: 0, limits: 0, wholeSide: [] };
  for (let seed = FIRST_SEED; seed < FIRST_SEED + TRIALS; seed++) {
    const { base, device, cloud, history } = scenario(seed, { notes });
    const label = `seed ${seed}${notes ? ' with notes lists' : ''} (replay with MERGE_FUZZ_SEED=${seed} MERGE_FUZZ_TRIALS=1)`;
    try {
      const result = mergeWorkspace(base, device, cloud);
      if (result.issues) {
        stats.questions++;
        assert.ok(result.issues.length > 0, `${label}: empty issue list`);
        for (const choice of ['device', 'cloud', issue => issue.id.length % 2 ? 'device' : 'cloud']) {
          checkResult(resolveAll(base, device, cloud, choice), `${label}, answering ${typeof choice === 'string' ? choice : 'mixed'}`, stats);
        }
      } else if (result.limit) {
        stats.limits++;
      } else {
        if (Object.keys(result).length === 0) {
          stats.wholeSide.push(String(seed));
        } else {
          stats.merged++;
          checkResult(result, label, stats);
          checkNothingLost(base, device, cloud, result.workspace, label);
          assert.deepEqual(stored(mergeWorkspace(base, device, cloud).workspace), stored(result.workspace), `${label}: merge is not deterministic`);
        }
      }

      // One side unchanged: the merge is the other side's workspace.
      assert.deepEqual(stored(mergeWorkspace(base, base, cloud).workspace?.categories), stored(cloud.categories), `${label}: unchanged device`);
      assert.deepEqual(stored(mergeWorkspace(base, device, base).workspace?.categories), stored(device.categories), `${label}: unchanged cloud`);
      // Both sides made the same changes.
      assert.deepEqual(stored(mergeWorkspace(base, device, device).workspace?.categories), stored(device.categories), `${label}: identical sides`);
    } catch (error) {
      console.error(`Histories for seed ${seed}: ${JSON.stringify(history)}`);
      throw error;
    }
  }
  console.log(`merge fuzz${notes ? ' with notes lists' : ''}: ${stats.merged} merged, ${stats.questions} asked questions, ${stats.limits} hit limits, `
    + `${stats.wholeSide.length} fell back to keeping one side (seeds ${[...new Set(stats.wholeSide)].join(', ') || 'none'})`);
  // Make sure the generator exercises all three outcomes, not just easy merges.
  assert.ok(stats.merged > TRIALS / 4, `too few clean merges: ${JSON.stringify(stats)}`);
  if (TRIALS >= 100) assert.ok(stats.questions > 0, `no trial produced questions: ${JSON.stringify(stats)}`);
});

// Every task, list and category in undo history, including those inside deleted entries.
function trashIds(workspace) {
  return workspace.trash.flatMap(({ entity }) => [entity.id, ...(entity.tasks ?? []).map(task => task.id),
    ...(entity.lists ?? []).flatMap(list => [list.id, ...list.tasks.map(task => task.id)])]);
}
const holdersOf = (workspace, id) => workspace.trash.filter(({ entity }) => entity.id === id
  || entity.tasks?.some(task => task.id === id)).map(({ entity }) => entity.id);

// Both devices delete the list "Today", but the cloud first deletes "Draft the brief" from it.
test('a task deleted before its list is kept once in undo history, whichever version is chosen', () => {
  const { base, device, cloud } = scenario(110);
  for (const choice of ['device', 'cloud']) {
    const { workspace } = resolveAll(base, device, cloud, choice);
    assert.ok(workspace, `answering ${choice} fell back to keeping one side`);
    const ids = trashIds(workspace);
    assert.equal(new Set(ids).size, ids.length, `answering ${choice} left duplicates in undo history`);
    // The device's "Today" still holds the task. The cloud's does not, so it keeps its own entry.
    assert.deepEqual(holdersOf(workspace, 'draft'), [choice === 'device' ? 'today' : 'draft']);
  }
});

test('the two versions of a deleted list read differently when they hold different tasks', () => {
  const { base, device, cloud } = scenario(110);
  const choices = new Map(mergeWorkspace(base, device, cloud).issues.map(issue => [issue.id, 'device']));
  const issue = mergeWorkspace(base, device, cloud, choices).issues.find(({ id }) => id === 'trash:today');
  assert.notEqual(issue.device, issue.cloud);
  assert.match(issue.device, /Tasks: Draft the brief, Review the brief/);
  assert.match(issue.cloud, /Tasks: Review the brief$/);
});

// The cloud moves "Sketch a direction" from "Ideas" to "Home" and deletes "Home". The device
// deletes "Ideas" with the task still in it.
test('a task moved and deleted on one side is kept in the list it was moved to', () => {
  const { base, device, cloud } = scenario(747);
  const { workspace } = resolveAll(base, device, cloud, 'device');
  assert.ok(workspace, 'fell back to keeping one side');
  const ids = trashIds(workspace);
  assert.equal(new Set(ids).size, ids.length);
  assert.deepEqual(holdersOf(workspace, 'sketch'), ['home']);
});

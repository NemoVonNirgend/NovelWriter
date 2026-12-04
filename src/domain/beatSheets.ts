/** Optional starting outlines: well-known story structures as a list of
 *  planned events the author then rewrites, moves or deletes. Applying one adds
 *  planned events only; it never touches scenes or prose, and beats the book
 *  already has under the same title are left alone. */
import { saveBeat } from './authorEdits';
import type { AuthorWorkspace } from './workspace';

export interface BeatSheetStep { title: string; about: string; where: string }
export interface BeatSheet { id: string; name: string; summary: string; steps: BeatSheetStep[] }
const step = (title: string, where: string, about: string): BeatSheetStep => ({ title, where, about });

export const BEAT_SHEETS: readonly BeatSheet[] = [
  { id: 'three-act', name: 'Three acts', summary: 'Setup, confrontation, resolution: eight turning points.', steps: [
    step('Opening', 'Act one · start', 'Who we follow and what their ordinary life looks like before anything changes.'),
    step('Inciting incident', 'Act one · about 10%', 'The event that disturbs that life and raises the question the book will answer.'),
    step('First turning point', 'Act one · about 25%', 'A choice or event that commits the lead to the story; there is no easy way back.'),
    step('Rising trouble', 'Act two · 25–50%', 'Attempts, obstacles and new allies or enemies; each try costs more than the last.'),
    step('Midpoint', 'Act two · about 50%', 'A reversal or revelation that changes what the lead thinks the problem is.'),
    step('Second turning point', 'Act two · about 75%', 'The lowest moment: the plan fails and something that mattered is lost.'),
    step('Climax', 'Act three · about 90%', 'The decisive confrontation, where the lead acts on what they have learned.'),
    step('Resolution', 'Act three · end', 'The new normal, and what the journey cost or changed.'),
  ] },
  { id: 'save-the-cat', name: 'Save the Cat (15 beats)', summary: 'Blake Snyder’s fifteen-beat structure, widely used for commercial fiction.', steps: [
    step('Opening Image', 'Act one · 0–1%', 'A snapshot of the lead and their world before the change.'),
    step('Theme Stated', 'Act one · about 5%', 'Someone says, often in passing, what the lead will have to learn.'),
    step('Setup', 'Act one · 1–10%', 'The lead’s life, flaws and the people in it; what must change.'),
    step('Catalyst', 'Act one · about 10%', 'The event that knocks the lead’s life off course.'),
    step('Debate', 'Act one · 10–20%', 'The lead hesitates: should they act, and what will it cost?'),
    step('Break into Two', 'Act two · about 20%', 'The lead chooses, and steps into a new situation.'),
    step('B Story', 'Act two · about 22%', 'A second thread, often a relationship, that carries the theme.'),
    step('Fun and Games', 'Act two · 20–50%', 'What the premise promised: the lead in the new situation, for better or worse.'),
    step('Midpoint', 'Act two · about 50%', 'A false victory or false defeat that raises the stakes.'),
    step('Bad Guys Close In', 'Act two · 50–75%', 'Pressure builds from outside and from the lead’s own flaws.'),
    step('All Is Lost', 'Act two · about 75%', 'The worst moment; something or someone is lost.'),
    step('Dark Night of the Soul', 'Act two · 75–80%', 'The lead faces what went wrong and why.'),
    step('Break into Three', 'Act three · about 80%', 'A new idea, drawn from both threads, shows a way forward.'),
    step('Finale', 'Act three · 80–99%', 'The lead puts the lesson into action and settles the central problem.'),
    step('Final Image', 'Act three · 99–100%', 'A snapshot that mirrors the opening and shows what changed.'),
  ] },
  { id: 'heros-journey', name: 'Hero’s journey (12 stages)', summary: 'Departure, initiation and return, after Campbell and Vogler.', steps: [
    step('Ordinary world', 'Departure', 'The lead at home, before the adventure.'),
    step('Call to adventure', 'Departure', 'A problem or invitation arrives.'),
    step('Refusal of the call', 'Departure', 'Fear or duty holds the lead back.'),
    step('Meeting the mentor', 'Departure', 'Someone gives advice, training or a gift.'),
    step('Crossing the threshold', 'Departure', 'The lead leaves the familiar world.'),
    step('Tests, allies, enemies', 'Initiation', 'The rules of the new world are learned the hard way.'),
    step('Approach', 'Initiation', 'Preparation for the central danger.'),
    step('Ordeal', 'Initiation', 'The lead faces their greatest fear and is changed by it.'),
    step('Reward', 'Initiation', 'What is won by surviving: an object, knowledge, a reconciliation.'),
    step('The road back', 'Return', 'The consequences give chase; the lead commits to finishing.'),
    step('Resurrection', 'Return', 'A final test where everything learned is needed.'),
    step('Return with the elixir', 'Return', 'The lead comes home with something that helps others.'),
  ] },
  { id: 'seven-point', name: 'Seven points', summary: 'Hook to resolution through two plot turns and two pinches.', steps: [
    step('Hook', 'Start', 'The lead’s starting state, the opposite of where they will end.'),
    step('First plot turn', 'About 25%', 'The conflict arrives and the lead’s world changes.'),
    step('First pinch', 'About 37%', 'Pressure that forces the lead to act.'),
    step('Midpoint', 'About 50%', 'The lead moves from reacting to acting.'),
    step('Second pinch', 'About 62%', 'The worst pressure yet; all seems lost.'),
    step('Second plot turn', 'About 75%', 'The lead gains the last thing needed to win.'),
    step('Resolution', 'End', 'The conflict is settled and the lead reaches their end state.'),
  ] },
];

/** Add a template's steps as planned events. Returns how many were added. */
export function applyBeatSheet(w: AuthorWorkspace, id: string): number {
  const sheet = BEAT_SHEETS.find(s => s.id === id); if (!sheet) throw new Error('That outline is not available.');
  const have = new Set(w.beats.map(b => b.title.trim().toLowerCase()));
  let added = 0;
  for (const s of sheet.steps) {
    if (have.has(s.title.toLowerCase())) continue;
    saveBeat(w, { title: s.title, description: s.about, time_label: s.where, layer: 'plan', scene_id: null });
    added++;
  }
  return added;
}

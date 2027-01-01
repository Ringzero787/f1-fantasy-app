/**
 * F-201: the parts of the rules guide that follow the 2027 rules, as plain data so they can be
 * tested without rendering the guide.
 *
 * The server decides every rule here (functions/src/locks/unlockRules.ts for the unlock,
 * functions/src/pricing/expectedPrices.ts for prices). This is only the wording, and it must say
 * what those files do. The unlock count comes from the server's setting, so a changed limit needs
 * no store build; 0 switches the unlock off and the guide then says nothing about it.
 */
export type RulesBlock =
  | { type: 'paragraph'; text: string }
  | { type: 'heading'; text: string }
  | { type: 'table'; headers: string[]; rows: string[][] }
  | { type: 'bullets'; items: string[] };

const upTo = (n: number): string => (n === 1 ? 'Once' : `Up to ${n} times`);

/** The Lockout section. `unlocks` is the season's limit (unlockLimit in lineupUnlock.ts). */
export function lockoutBlocks(unlocks: number): RulesBlock[] {
  const blocks: RulesBlock[] = [
    { type: 'heading', text: 'Team Lockout' },
    {
      type: 'paragraph',
      text: 'Your team locks before each race weekend so you can’t make changes during the event.',
    },
    {
      type: 'bullets',
      items: [
        'Normal weekend: locks at Qualifying start',
        'Sprint weekend: locks at Sprint Qualifying start',
        'Teams reopen after the race is marked complete',
      ],
    },
  ];
  if (unlocks > 0) {
    blocks.push(
      { type: 'heading', text: 'Lineup Unlock' },
      {
        type: 'paragraph',
        text: `${upTo(unlocks)} a season you can reopen a locked lineup after qualifying and change your drivers, your constructor and your Ace at current prices.`,
      },
      {
        type: 'bullets',
        items: [
          'Opens once qualifying has been scored (on a sprint weekend, once the sprint has been scored too)',
          'Closes 1 hour before the race starts, and your lineup locks again',
          'Points already scored that weekend stay with the picks that earned them; a new pick starts from zero',
          'One unlock per race weekend',
          'Unused unlocks do not carry over to the next season',
        ],
      },
    );
  }
  blocks.push(
    { type: 'heading', text: 'Driver Lockout' },
    {
      type: 'paragraph',
      text: 'When a driver’s contract expires, or after 6 races in a row on your team, they can’t be re-signed for 1 race. This prevents exploiting short contracts for free loyalty resets.',
    },
  );
  return blocks;
}

/** The Prices section: the expected-points board (F-195), in force from 2027. */
export function priceBlocks(): RulesBlock[] {
  return [
    {
      type: 'paragraph',
      text: 'Every price is set again after each race from the points that driver is expected to score at the next one. A driver in form costs more; a driver out of form costs less.',
    },
    { type: 'heading', text: 'How a Price Is Set' },
    {
      type: 'bullets',
      items: [
        'Expected points come from a driver’s last 9 races and last 8 qualifying sessions',
        'Races from the current season count double',
        'A retirement counts against a driver twice: as a poor finish, and as a higher chance of retiring again',
        'A constructor is priced from the average of its two drivers',
        'Sprint results and fastest laps do not move prices',
      ],
    },
    { type: 'heading', text: 'Good to Know' },
    {
      type: 'bullets',
      items: [
        'Prices are set again after every race, including for drivers who did not race',
        'The total of all driver prices grows 0.5% per round, so prices drift up slightly through the season; a single price can still fall',
        'Minimum price: $10',
        'A driver with fewer than 4 recent races is priced just behind their teammate',
      ],
    },
  ];
}

const ORDINAL = ['1st', '2nd', '3rd', '4th', '5th', '6th', '7th', '8th', '9th', '10th', '11th', '12th', '13th', '14th', '15th', '16th', '17th', '18th', '19th', '20th', '21st', '22nd'];
/** What each finishing position earns before the position bonus, as functions/src/scoring/scoringCore.ts RACE_POINTS. */
export const GUIDE_RACE_POINTS = [45, 37, 33, 29, 26, 23, 20, 17, 14, 12, 10, 9, 8, 7, 6, 5, 4, 3, 2, 1, 0, 0];

/** The Race Scoring section (F-219). Every number here is the scoring code's; the test compares them. */
export function scoringBlocks(): RulesBlock[] {
  return [
    { type: 'paragraph', text: 'A driver earns points for where they finish, plus a position bonus that reaches all 22 places. Every classified finisher scores.' },
    { type: 'heading', text: 'Race Points' },
    {
      type: 'table',
      headers: ['Pos', 'Finish', 'Bonus', 'Total'],
      rows: GUIDE_RACE_POINTS.map((pts, i) => [ORDINAL[i], String(pts), `+${22 - i}`, String(pts + 22 - i)]),
    },
    { type: 'heading', text: 'Qualifying Points' },
    { type: 'paragraph', text: 'Qualifying scores on every weekend, sprint weekends included.' },
    {
      type: 'table',
      headers: ['Pos', 'Pts'],
      rows: [['P1–P3', '5'], ['P4–P7', '4'], ['P8–P11', '3'], ['P12–P15', '2'], ['P16', '1'], ['P17 and below', '0']],
    },
    { type: 'heading', text: 'Sprint Points (Top 8)' },
    { type: 'paragraph', text: 'Sprint races are scored on their own once the sprint ends. A shorter race with smaller rewards.' },
    {
      type: 'table',
      headers: ['Pos', 'Pts', 'Pos', 'Pts'],
      rows: [['1st', '5', '5th', '2'], ['2nd', '4', '6th', '2'], ['3rd', '3', '7th', '1'], ['4th', '3', '8th', '1']],
    },
    {
      type: 'bullets',
      items: ['Sprint DNF/DSQ: −3 pts', 'Your Ace’s sprint points are doubled', 'Constructors do not score in sprints', 'Sprint weekends are marked on the calendar'],
    },
    { type: 'heading', text: 'Bonuses & Penalties' },
    {
      type: 'table',
      headers: ['Event', 'Points'],
      rows: [
        ['Fastest Lap (top 10 only)', '+1'],
        ['Per position gained', '+1'],
        ['Per position lost', '−1'],
        ['DNF on the first lap', '−8'],
        ['DNF on the last lap', '−2'],
        ['DNF in between', '−7 to −3, less the further they got'],
        ['DSQ (Disqualified)', '−5'],
        ['Did not start', '0'],
      ],
    },
    { type: 'paragraph', text: 'Constructor scoring: the sum of both drivers’ race finish points and position bonuses, plus both drivers’ qualifying points.' },
  ];
}

/** The Loyalty section (F-219): the bonus by races already held, which a contract and the six-in-a-row rule both end at six. */
export const LOYALTY_BY_RACE = [0, 1, 2, 3, 5, 7];
export function loyaltyBlocks(): RulesBlock[] {
  const total = LOYALTY_BY_RACE.reduce((a, b) => a + b, 0);
  return [
    { type: 'paragraph', text: 'Keep a driver or a constructor and they earn a bonus that grows with each race. It starts again when they leave your team.' },
    { type: 'table', headers: ['Race With You', 'Bonus'], rows: LOYALTY_BY_RACE.map((b, i) => [ORDINAL[i], b === 0 ? '0' : `+${b}`]) },
    { type: 'bullets', items: [`A full six-race contract earns ${total} bonus points`, 'The bonus is not doubled for your Ace'] },
  ];
}

/** F-219: the automatic Ace, said only while the server has it switched on. */
export const autoAceLines = (gameRules: unknown): string[] =>
  (gameRules as Record<string, unknown> | null | undefined)?.autoAce === true
    ? ['If you have not set an Ace when the weekend locks, one is set for you. You can still change it until your Ace locks']
    : [];

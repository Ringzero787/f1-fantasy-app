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

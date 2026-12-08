/**
 * Reddit-flavoured trivia used by the two security doors of the capital ship.
 * Kept local and typed so the breach works offline and Devvit/Reddit builds can
 * swap the bank without touching the scene code.
 */

export interface TriviaQuestion {
  id: string;
  /** Question shown in the door console. */
  prompt: string;
  options: string[];
  /** Index into `options`. */
  answer: number;
  /** Small attribution line under the modal. */
  source: string;
}

export type TriviaDoor = 1 | 2;

export const DOOR_TRIVIA: Record<TriviaDoor, TriviaQuestion[]> = {
  1: [
    {
      id: 'op',
      prompt: 'A thread starts with "OP says…". What does OP mean on Reddit?',
      options: ['Over Powered', 'Original Poster', 'Open Post', 'Official Page'],
      answer: 1,
      source: 'r/help · Reddit culture',
    },
    {
      id: 'ama',
      prompt: 'What is an AMA on Reddit?',
      options: [
        'Ask Me Anything: the community asks and the guest answers',
        'Automated Moderation Action',
        'A Monthly Award',
        'A Meme Archive',
      ],
      answer: 0,
      source: 'r/IAmA · Reddit culture',
    },
    {
      id: 'cake-day',
      prompt: 'When is your "cake day"?',
      options: [
        'The day of your real birthday',
        'The anniversary of your account creation',
        'The day of your first post',
        'Every January 1st',
      ],
      answer: 1,
      source: 'r/help · Reddit culture',
    },
    {
      id: 'upvote',
      prompt: 'What does the upvote button do?',
      options: [
        'Deletes the comment',
        'Marks content as useful or relevant',
        'Blocks the author',
        'Sends it straight to the front page',
      ],
      answer: 1,
      source: 'r/reddit.com · mechanics',
    },
    {
      id: 'snoo',
      prompt: 'What is the name of Reddit\'s alien mascot?',
      options: ['Snoo', 'Karma', 'Narwhal', 'Alien Blue'],
      answer: 0,
      source: 'r/blog · Reddit culture',
    },
    {
      id: 'askreddit',
      prompt: 'What happens in r/AskReddit?',
      options: [
        'Users ask the community open questions and everyone answers',
        'Only moderators may post questions',
        'Every answer must include a source link',
        'Questions are limited to tech support',
      ],
      answer: 0,
      source: 'r/AskReddit',
    },
    {
      id: 'cake-icon',
      prompt: 'What appears next to your username on your cake day?',
      options: ['A small cake icon', 'A golden crown', 'A narwhal', 'A flashing red dot'],
      answer: 0,
      source: 'r/help · Reddit culture',
    },
    {
      id: 'upvote-fuzz',
      prompt: 'Why do vote counts sometimes change by one or two on refresh?',
      options: [
        'Reddit fuzzes the numbers to confuse spam bots',
        'Your account is losing karma',
        'The post is being edited',
        'Browsers cache the wrong value',
      ],
      answer: 0,
      source: 'r/reddit.com · vote fuzzing',
    },
    {
      id: 'throwaway',
      prompt: 'Why do some Reddit users post from a \"throwaway\" account?',
      options: [
        'To share something sensitive without linking it to their main identity',
        'To gain extra karma faster',
        'To post without a username at all',
        'To unlock subreddits early',
      ],
      answer: 0,
      source: 'r/help · accounts',
    },
  ],
  2: [
    {
      id: 'karma',
      prompt: 'What is karma on Reddit?',
      options: [
        'Money to buy awards',
        'A score that adds up the votes your posts and comments receive',
        'The number of subreddits you belong to',
        'The days in a row you have been online',
      ],
      answer: 1,
      source: 'r/help · reputation',
    },
    {
      id: 'eli5',
      prompt: 'The subreddit r/explainlikeimfive (ELI5) is for…',
      options: [
        'Sharing children\'s drawings',
        'Explaining complex topics in a simple way',
        'Posting recipes for kids',
        'Organising role-playing games',
      ],
      answer: 1,
      source: 'r/explainlikeimfive',
    },
    {
      id: 'automod',
      prompt: 'What is u/AutoModerator?',
      options: [
        'A moderation bot that applies rules automatically',
        'The founder of Reddit',
        'A verified news user',
        'The private messaging system',
      ],
      answer: 0,
      source: 'r/modnews · moderation',
    },
    {
      id: 'r-place',
      prompt: 'What kind of event is r/place?',
      options: [
        'A collaborative canvas where every user places one pixel',
        'A buy-and-sell forum',
        'A photography contest',
        'The user location registry',
      ],
      answer: 0,
      source: 'r/place · events',
    },
    {
      id: 'flair',
      prompt: 'What is a \"flair\" on Reddit?',
      options: [
        'A small tag or label attached to a user or a post',
        'A private message',
        'A type of award',
        'The vote history of a thread',
      ],
      answer: 0,
      source: 'r/modhelp · features',
    },
    {
      id: 'crosspost',
      prompt: 'What does crossposting a thread do?',
      options: [
        'Shares the same post into another subreddit',
        'Deletes it from the original subreddit',
        'Turns it into a private message',
        'Locks it for new comments',
      ],
      answer: 0,
      source: 'r/help · mechanics',
    },
    {
      id: 'til',
      prompt: 'What does the subreddit r/todayilearned (TIL) share?',
      options: [
        'Interesting facts people learned that day',
        'Daily news headlines only',
        'Study guides for exams',
        'Personal diaries',
      ],
      answer: 0,
      source: 'r/todayilearned',
    },
    {
      id: 'all-vs-popular',
      prompt: 'How does r/all differ from r/popular?',
      options: [
        'r/all shows every public subreddit, r/popular filters out some mature ones',
        'They are the same feed with a different name',
        'r/popular is only for moderators',
        'r/all is limited to text posts',
      ],
      answer: 0,
      source: 'r/help · feeds',
    },
  ],
};

/** Deterministic pick per door and run seed, so a restart keeps the same gauntlet. */
export function pickTrivia(door: TriviaDoor, seed: number): TriviaQuestion {
  const bank = DOOR_TRIVIA[door];
  const index = Math.abs(Math.imul(seed ^ (door * 0x9e3779b1), 0x85ebca6b)) % bank.length;
  return bank[index];
}

/** Follow-up question after a failed attempt: never repeats the one just missed. */
export function pickOtherTrivia(
  door: TriviaDoor,
  seed: number,
  avoidId: string,
): TriviaQuestion {
  const pool = DOOR_TRIVIA[door].filter((question) => question.id !== avoidId);
  const bank = pool.length > 0 ? pool : DOOR_TRIVIA[door];
  const index = Math.abs(Math.imul(seed ^ (door * 0x85ebca77), 0xc2b2ae35)) % bank.length;
  return bank[index];
}

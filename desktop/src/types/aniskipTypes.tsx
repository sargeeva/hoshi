export const SkipEventTypes = {
  Intro: 'op',
  Outro: 'ed',
  Recap: 'recap',
  /** the song plays over the story: gets the button, isn't skipped automatically */
  MixedIntro: 'mixed-op',
  MixedOutro: 'mixed-ed',
}

export type SkipEventType = typeof SkipEventTypes[keyof typeof SkipEventTypes];

export interface SkipEvent {
  episodeLength: number,
  interval: {
    startTime: number,
    endTime: number,
  },
  skipId: string,
  skipType: SkipEventType
}


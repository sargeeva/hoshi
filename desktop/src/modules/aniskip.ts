import { SkipEvent, SkipEventTypes } from "../types/aniskipTypes";
import { makeRequest } from "./requests";

const AniSkip = {
  baseUrl: "https://api.aniskip.com/",
  getSkipEvents: async function(
    malId: number,
    episodeNumber: number,
    episodeLength: number = 0
  ) {
    try {
      const data = await makeRequest('GET', `${this.baseUrl}v2/skip-times/${malId}/${episodeNumber}?types=op&types=ed&types=mixed-op&types=mixed-ed&types=recap&episodeLength=${Math.floor(episodeLength)}`);

      if(!data.found)
        return [];

      return data.results as SkipEvent[];
    } catch {
      return [];
    }
  },
  /** one intro and one outro at most, each under its right name */
  tidy: function(
    events: SkipEvent[],
    duration: number
  ) {
    const has = (list: SkipEvent[], type: string) => list.some((e) => e.skipType === type);
    const isLate = (e: SkipEvent) => e.skipType === 'op' && duration > 0 && e.interval.startTime > duration * 0.6;
    // first episodes often close with the opening song: that's an outro
    const named = events.flatMap((e) => {
      if (!isLate(e)) return [e];
      return has(events, 'ed') || has(events, 'mixed-ed') ? [] : [{ ...e, skipType: SkipEventTypes.Outro }];
    });
    return named.filter((e) => !e.skipType.startsWith('mixed-') || !has(named, e.skipType.replace('mixed-', '')));
  },
  getCurrentEvent: function(
    time: number,
    skipEvents: SkipEvent[],
  ) {
    if(!skipEvents || skipEvents.length === 0)
      return;

    for(const skipEvent of skipEvents) {
      const interval = skipEvent.interval;

      if(interval.startTime <= time && interval.endTime > time)
        return skipEvent
    }
  },
  getEventName: function(
    skipEvent: SkipEvent
  ) {
    const type = skipEvent.skipType.replace('mixed-', '');
    return Object.entries(SkipEventTypes).find(([, value]) => value === type)?.[0];
  }
}


export default AniSkip;

/**
 * The house's time zone.
 *
 * The add-on runs in a container, which has no idea what time it is at the
 * house - it is on UTC while the house is on AEDT.  That matters: the daily
 * counters roll over at midnight *there*, and the checks that decide when a
 * counter is allowed to go down use the local hour.
 *
 * The user can set the time zone in the add-on's options.  If they have not,
 * Home Assistant is asked what time zone it is configured for, through the
 * supervisor's API - the add-on is given a token for that when
 * `homeassistant_api: true` is set in config.yaml.
 */
import http from 'node:http';

const SUPERVISOR = 'http://supervisor';

/** How long to wait for Home Assistant to answer. */
const TIMEOUT_MS = 5000;

/**
 * Ask Home Assistant what time zone it is in.
 *
 * Returns undefined if it cannot be found - the caller then falls back on the
 * container's own time.
 */
export function fetchHomeAssistantTimeZone(
  token: string | undefined,
): Promise<string | undefined> {
  if (!token) return Promise.resolve(undefined);
  return new Promise((resolve) => {
    const request = http.get(
      `${SUPERVISOR}/core/api/config`,
      {
        headers: {Authorization: `Bearer ${token}`},
        timeout: TIMEOUT_MS,
      },
      (response) => {
        if (response.statusCode !== 200) {
          response.resume();
          resolve(undefined);
          return;
        }
        let body = '';
        response.setEncoding('utf8');
        response.on('data', (chunk) => {
          body += chunk;
        });
        response.on('end', () => {
          try {
            const config = JSON.parse(body) as {time_zone?: string};
            resolve(config.time_zone || undefined);
          } catch {
            resolve(undefined);
          }
        });
      },
    );
    request.on('timeout', () => {
      request.destroy();
      resolve(undefined);
    });
    request.on('error', () => resolve(undefined));
  });
}

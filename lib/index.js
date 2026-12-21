/**
 * dsh-mine-tab — host half.
 *
 * The browser half (`lib/client.js`) owns everything the feature needs: it
 * registers the "我的" (Mine) Conversation view target, derives user inputs and
 * choices from the loaded Session event window, and renders the list. The
 * host row exists only as the bundle anchor for that client module, so
 * `apply` registers nothing and requires no services.
 *
 * @module dsh-mine-tab
 */

/** Host plugin name; matches the row id in `cordis.patch.yml`. */
export const name = 'mine-tab'

/**
 * Keep the plugin row active without contributing host behavior.
 */
export function apply() {}

/**
 * Sanity checks on values the dongle sometimes serves from a stale cache.
 *
 * The dongle's meter table comes and goes, and when it answers from a stale
 * copy it hands out values from hours ago - in Home Assistant that shows up as
 * a graph that saw-tooths up and down.  A counter cannot move by more than the
 * inverter can deliver between two polls, a running total never goes down, and
 * a daily counter only goes down when it resets at midnight.
 */
import type {Field} from './registers';

/** The last value seen for each field. */
const lastValues = new Map<string, number>();

/**
 * How many polls in a row may reject a value before it is taken anyway.
 *
 * The checks are there to keep a stale reading out, but a stale reading that
 * gets in once would otherwise be kept for ever: the battery's state of
 * charge was latched at 38 % because the dongle served a stale copy of the
 * battery table, and every correct reading after that - 96 % - was rejected as
 * too big a jump. The grid's energy counters were latched at 0 the same way.
 *
 * So a value that is rejected again and again is eventually taken as it is:
 * it is more likely to be the truth than the value being held on to.
 */
const STUCK_POLLS = 8;

/** How many polls in a row each field's value has been rejected for. */
const stuck = new Map<string, number>();

/**
 * Check a value against the previous one and keep the old value if the new
 * one cannot be real.
 *
 * Returns undefined when there is no value worth publishing at all.
 */
export function saneValue(
  field: Field,
  value: number,
  hour: number,
  others: Map<string, number>,
): number | undefined {
  const rules = field.sanity;
  if (!rules) return value;
  const previous = lastValues.get(field.name);

  /** Take the value as it is, and remember it */
  const accept = (taken: number): number => {
    lastValues.set(field.name, taken);
    stuck.delete(field.name);
    return taken;
  };

  /** The value cannot be real - keep the old one, unless it has been a while */
  const reject = (): number | undefined => {
    const count = (stuck.get(field.name) ?? 0) + 1;
    if (count >= STUCK_POLLS) {
      // it has been rejected for too long - take it as it is
      stuck.delete(field.name);
      return accept(value);
    }
    stuck.set(field.name, count);
    return previous;
  };

  /** The value cannot be real - keep the old one, and keep on keeping it */
  const rejectHard = (): number | undefined => {
    stuck.delete(field.name);
    return previous;
  };

  if (rules.product !== undefined) {
    // the value has to agree with two other values multiplied together
    const a = others.get(rules.product.a);
    const b = others.get(rules.product.b);
    if (a !== undefined && b !== undefined) {
      const expected = Math.abs(a * b);
      // the current register reads zero while the battery is barely moving, and
      // then there is nothing to compare against
      if (expected > 1) {
        // The power register is 16 bits and signed, so it can only carry
        // +/-3276.7 W.  Above that the inverter's own value wraps round: the
        // true value times ten is kept in sixteen bits, so the sign flips.
        // 5.3 kW discharging read -1246.6 W, and 3.4 kW charging read
        // +3153.6 W.  There is no relying on the register there: use the
        // voltage and the current for the size and flip the register's sign.
        const limit = 32767 * field.scale;
        const plausibleMax = field.plausible?.[1] ?? Infinity;
        if (expected > limit) {
          if (expected > plausibleMax) return rejectHard();
          return accept(-Math.sign(value) * expected);
        }
        if (
          Math.abs(Math.abs(value) - expected) >
          expected * rules.product.tolerance
        ) {
          // below the limit the value should agree with the voltage and the
          // current: it does not, so it is stale or corrupt and the last good
          // one is kept
          return rejectHard();
        }
      }
    }
  }

  if (rules.maxOf !== undefined) {
    // a daily counter can never be larger than the total it belongs to
    const total = others.get(rules.maxOf);
    if (total !== undefined && value > total) {
      return reject();
    }
  }
  if (rules.minValue !== undefined && value < rules.minValue) {
    // an amount of energy is never negative - the dongle works the daily
    // counters out by subtracting a snapshot taken at midnight, so a stale
    // reading of the total can make the daily one go negative
    return reject();
  }
  if (previous === undefined) {
    return accept(value);
  }
  const step = value - previous;
  let allowedDrop = false;
  if (step < 0) {
    if (rules.monotonic) {
      return reject();
    }
    if (rules.resetWindow) {
      const [from, to] = rules.resetWindow;
      allowedDrop =
        from <= to
          ? hour >= from && hour < to
          : hour >= from || hour < to;
    }
  }
  if (
    !allowedDrop &&
    rules.maxStep !== undefined &&
    Math.abs(step) > rules.maxStep
  ) {
    // too big to be real - keep the last good value
    return reject();
  }
  return accept(value);
}

/** Forget the history of one field, so the next value is taken as it is. */
export function resetSanity(fieldName?: string): void {
  if (fieldName === undefined) {
    lastValues.clear();
    stuck.clear();
    return;
  }
  lastValues.delete(fieldName);
  stuck.delete(fieldName);
}

/** The last good value of every field, so it can be saved and restored. */
export function sanityHistory(): Record<string, number> {
  return Object.fromEntries(lastValues);
}

/** Put the history back, so the checks keep working across a restart. */
export function restoreSanity(values: Record<string, number>): void {
  lastValues.clear();
  for (const [name, value] of Object.entries(values)) {
    lastValues.set(name, value);
  }
}

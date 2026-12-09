import { CHARACTERS, characterItemKey } from './character-store.js';
import { storeCatalog } from './store.js';

/**
 * The pool a rotation may draw from. This lives outside both the rotation
 * service (which must not import the store and create a cycle) and the command
 * (which needs the same pool as the scheduler), so the two can never disagree
 * about what is eligible.
 *
 * Characters join the pool as `character:<id>` keys. Their tab stays
 * manager-only until the category is enabled in `/store-config`, at which point
 * members see the featured and owned ones.
 */
export function rotationEligibleItems(guildId) {
  const catalog = storeCatalog(guildId)
    .filter((item) => item.enabled && Number(item.price) > 0)
    .map((item) => ({
      key: item.key,
      type: item.type,
      name: item.name,
      price: Number(item.price),
    }));

  const characters = CHARACTERS.filter((character) => Number(character.price) > 0).map(
    (character) => ({
      key: characterItemKey(character.id),
      type: 'character',
      name: character.name,
      price: Number(character.price),
    }),
  );

  return [...catalog, ...characters];
}

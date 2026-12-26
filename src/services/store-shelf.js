import { CHARACTERS, characterItemKey, lockedCharacterIds } from './character-store.js';
import { auctionedBackgroundKeys, storeCatalog } from './store.js';

/**
 * The pool a rotation may draw from. This lives outside both the rotation
 * service (which must not import the store and create a cycle) and the command
 * (which needs the same pool as the scheduler), so the two can never disagree
 * about what is eligible.
 *
 * Characters join the pool as `character:<id>` keys. Their tab stays
 * manager-only until the category is enabled in `/store-config`, at which point
 * members see the featured and owned ones. A character with a pending order or
 * a confirmed sale is locked out of every future shelf.
 */
export function rotationEligibleItems(guildId) {
  const auctioned = auctionedBackgroundKeys(guildId);
  const catalog = storeCatalog(guildId)
    .filter((item) => item.enabled && Number(item.price) > 0)
    .filter((item) => !(item.type === 'background' && auctioned.has(item.key)))
    .map((item) => ({
      key: item.key,
      type: item.type,
      name: item.name,
      price: Number(item.price),
    }));

  const locked = lockedCharacterIds(guildId);

  const characters = CHARACTERS.filter(
    (character) => Number(character.price) > 0 && !locked.has(character.id),
  ).map((character) => ({
    key: characterItemKey(character.id),
    type: 'character',
    name: character.name,
    price: Number(character.price),
  }));

  return [...catalog, ...characters];
}

// What the blocks in shop/ ask for. Visitors' browsers send these requests, so everything in them is checked here.
// `visitor.key` is the same for one visitor for a day and says nothing about them: enough for one rating each.
const summary = async (ctx, productId, key) => {
  const all = await ctx.data.collection("ratings").find({ productId }, { limit: 1000 });
  return { count: all.length, average: all.length ? Math.round((all.reduce((n, r) => n + r.stars, 0) / all.length) * 10) / 10 : null, mine: all.find((r) => r.key === key)?.stars ?? null };
};
const idOf = (input) => { if (typeof input?.productId !== "string" || input.productId.length > 64) throw new Error("Which product?"); return input.productId; };

export default {
  shopActions: {
    async ratings(ctx, input, { key }) { return summary(ctx, idOf(input), key); },
    async rate(ctx, input, { key }) {
      const productId = idOf(input), { stars } = input;
      if (!Number.isInteger(stars) || stars < 1 || stars > 5) throw new Error("One to five stars, please.");
      const ratings = ctx.data.collection("ratings"), [mine] = await ratings.find({ productId, key }, { limit: 1 });
      if (mine) await ratings.update(mine.id, { stars }); else await ratings.insert({ productId, key, stars, at: new Date().toISOString() });
      return summary(ctx, productId, key);
    },
  },
};

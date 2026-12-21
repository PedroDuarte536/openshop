// A step with a component of its own (shop/Wrapping.svelte). The component runs in the customer's browser; this code runs
// on the server, decides what is possible and what it costs, and checks what the component sends.
const PAPERS = { moss: { title: "Moss green", colour: "#5b7052" }, sand: { title: "Sand", colour: "#d8c3a5" }, night: { title: "Night blue", colour: "#1f2f56" } };

export default {
  async checkout(ctx, { values }) {
    const { price, papers } = await ctx.settings.get(), cents = Math.round(price * 100), choice = values.wrapping ?? {};
    const offered = papers.map((id) => ({ id, ...PAPERS[id] }));
    return {
      steps: {
        wrapping: {
          // The form says what can be answered. OpenShop checks it, and uses it if the component can't be shown.
          form: { properties: {
            paper: { type: "string", title: "Paper", oneOf: [{ const: "none", title: "No wrapping" }, ...offered.map((p) => ({ const: p.id, title: p.title, cents, charge: "wrapping" }))] },
            card: { type: "string", title: "Text on the card", maxLength: 80 },
          } },
          data: { papers: offered, cents },
        },
      },
      charges: PAPERS[choice.paper] ? [{ kind: "wrapping", label: `Gift wrapping, ${PAPERS[choice.paper].title.toLowerCase()}`, cents }] : [],
    };
  },
};

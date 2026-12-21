// Takes the place of the checkout's own address step. Whatever a step replaces, it has to provide what that step would
// have asked: here, the address the order goes to.
const SHOPS = {
  chiado: { title: "Maison Dune Chiado", hours: "Monday to Saturday, 10:00 to 19:00", address: { line1: "Rua Garrett 12", postcode: "1200-204", city: "Lisbon", country: "PT" } },
  ribeira: { title: "Maison Dune Ribeira", hours: "Every day, 11:00 to 20:00", address: { line1: "Cais da Ribeira 5", postcode: "4050-509", city: "Porto", country: "PT" } },
};

export default {
  async checkout(_ctx, { values }) {
    return {
      steps: {
        where: {
          form: { required: ["shop"], properties: {
            shop: { type: "string", title: "Shop", oneOf: Object.entries(SHOPS).map(([id, s]) => ({ const: id, title: s.title, description: `${s.address.line1}, ${s.address.city}. ${s.hours}` })) },
            day: { type: "string", title: "When", enum: ["tomorrow", "later"], enumNames: ["Tomorrow", "Later this week"], default: "tomorrow" },
          } },
          provides: SHOPS[values.where?.shop]?.address ?? null,
        },
      },
    };
  },
};

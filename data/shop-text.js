// The shop's own words: the home banner, the search chip, the bottom bar, the Help & Support page and the policies.
// These are the defaults. The admin portal (Shop text) changes any of them; the server sends the changes to the shop.
// One file for both: the shop loads it as a script, the server requires it.
// In the FAQ and the policies, {free} stands for the free-delivery amount. A sentence with {free} is left out when
// delivery is never free.
(function (root) {
  const SHOP_TEXT = {
    banner: {
      show: true,
      kicker: '', // blank: the delivery time for the customer's area
      headline: 'Fresh by\nnature.',
      sub: 'Farm-fresh fruits and vegetables, picked every morning',
      cta: 'Shop fresh',
    },
    chip: { show: true, label: 'Fresh\nstore' },
    nav: { home: 'Home', cats: 'Categories', fresh: 'Fresh', offers: 'Deals', help: 'Help' },
    sections: { posters: true, deals: true, explore: true, offers: true, steal: true, theme: true, categories: true, shelves: true },
    help: {
      title: 'How can we help you?',
      sub: '', // blank: the shop's name and opening hours
      showCall: true,
      showWhatsapp: true,
      showAsk: true,
      askTitle: 'Ask the shop',
      askSub: "Answers from today's stock",
      askHint: 'Ask whether something is in stock today, about a price, or anything else. The shop replies on WhatsApp.',
      showSuggest: true,
      suggestTitle: 'Suggest a product',
      suggestSub: 'Tell the shop what to keep',
      suggestHint: 'Tell the shop which product or brand you would like it to keep.',
      faqs: [
        { q: 'Where is my order?', a: "Open Your orders and tap Track. You see each step, from packing to the rider at your door, and the rider's number once they leave the shop." },
        { q: 'Can I cancel my order?', a: 'Yes, until the shop starts packing it. Open the order and tap Cancel order. If you paid online, the money goes back to the same payment method.' },
        { q: 'How much is delivery?', a: 'One delivery & platform fee is added. It depends on how far you are from the store, how heavy your cart is and the time of day (late nights and busy hours cost a little more). It is free on orders of {free} or more. You see it in your cart before you pay.' },
        { q: 'How can I pay?', a: 'Online with UPI, a card or net banking, or cash on delivery (cash or UPI to the rider).' },
        { q: 'An item was missing or damaged', a: 'Call or WhatsApp us with your order number. We will send the item again or refund it.' },
        { q: 'Which areas do you deliver to?', a: 'Areas across Chennai. Set your address at the top of the shop to see the delivery time for your area.' },
      ],
    },
    policies: [
      { title: 'Delivery', text: 'We deliver across Chennai by bike from the shop. The delivery time shown is an estimate for your area. Delivery is free on orders of {free} or more.' },
      { title: 'Cancellation', text: 'You can cancel an order until the shop starts packing it, from the order page.' },
      { title: 'Refunds and returns', text: 'Groceries are not returned. You get a refund if an item arrives damaged, missing, wrong or spoilt, or if your order does not reach you: report it from your order page soon after delivery. If you paid online and the order is cancelled, the money also comes back. Refunds go to the same payment method (banks usually take 5–7 working days) or, where the shop says so, to your Kripfresh wallet straight away.' },
      { title: 'Prices', text: 'Prices are in rupees and include taxes. The price you see in your cart is the price you pay.' },
      { title: 'Privacy', text: 'We use your phone number, name and address only to deliver your order and to send you updates about it. Your cart, wishlist and saved addresses stay on this device.' },
    ],
  };
  if (typeof module === 'object' && module.exports) module.exports = SHOP_TEXT;
  else root.SHOP_TEXT = SHOP_TEXT;
})(this);

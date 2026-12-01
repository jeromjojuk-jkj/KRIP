# KRIP — Quick Commerce

A fast, mobile-friendly quick-commerce (10-minute grocery delivery) storefront built with plain HTML, CSS and JavaScript — no build step, no dependencies.

## Features

- Delivery-ETA header with saved delivery address
- Live product search, 10 categories, sorting (price / discount)
- 34 products with MRP, discount badges and ADD / − qty + steppers
- Slide-in cart with bill details (items total, delivery & handling fees, free delivery over ₹199, savings), delivery-partner tip
- Place order → animated live order tracking
- Cart and address persist in `localStorage`
- Responsive: sticky bottom cart bar on mobile

## Run

Open `index.html` in a browser, or serve the folder:

```bash
python3 -m http.server 8000
```

Then visit http://localhost:8000.

## Customize

Products and categories live at the top of `app.js` (`PRODUCTS`, `CATEGORIES`). Fees are the `FREE_DELIVERY_AT`, `DELIVERY_FEE` and `HANDLING_FEE` constants.

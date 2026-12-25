/**
 * Default site copy & navigation. The store starts from DEFAULT_CONTENT and the Admin (Content page)
 * edits a copy of it, so this file is only the factory default. Customer reviews are clearly-labelled
 * sample content.
 */

const NAV_LINKS = [
  { id: 'nav-home', to: '/', label: 'Home', enabled: true },
  { id: 'nav-shop', to: '/shop', label: 'Shop', enabled: true },
  { id: 'nav-duvets', to: '/collections/duvet-covers', label: 'Duvet Covers', enabled: true },
  { id: 'nav-pillows', to: '/collections/pillows', label: 'Pillows', enabled: true },
  { id: 'nav-sets', to: '/collections/bedding-sets', label: 'Bedding Sets', enabled: true },
  { id: 'nav-about', to: '/about', label: 'About', enabled: true },
]

const ANNOUNCEMENTS = [
  { id: 'ann-sets', text: 'Save up to 15% on ready-made bedding sets', linkLabel: 'Shop sets', linkTo: '/collections/bedding-sets', enabled: true },
  { id: 'ann-story', text: 'Gentle on your skin. Considered in every detail.', linkLabel: 'Our story', linkTo: '/about', enabled: true },
]

const HERO_SLIDES = [
  {
    id: 'slide-hero',
    enabled: true,
    image: 'hero',
    eyebrow: 'Skin friendly bedding',
    title1: 'Comfort Your Skin.',
    title2: 'Elevate Your Sleep.',
    text: 'Premium bedding and pillow collections in carefully selected natural fabrics, made with sensitive skin in mind.',
    primaryLabel: 'Shop Bedding',
    primaryTo: '/shop',
    secondaryLabel: 'Explore Sets',
    secondaryTo: '/collections/bedding-sets',
  },
  {
    id: 'slide-builder',
    enabled: true,
    image: 'sageHeadboard',
    eyebrow: 'Bedding Set Builder',
    title1: 'Create Your',
    title2: 'Perfect Set.',
    text: 'Pair Pillows & Pillowcases with a duvet cover — each in its own size, fabric and colour.',
    primaryLabel: 'Build a Set',
    primaryTo: '/bedding-sets/builder',
    secondaryLabel: 'Ready-made Sets',
    secondaryTo: '/collections/bedding-sets',
  },
  {
    id: 'slide-silk',
    enabled: true,
    image: 'goldSilk',
    eyebrow: 'New arrivals',
    title1: 'Quietly Luminous.',
    title2: 'Softly Silk.',
    text: 'Our new Silk Blend Duvet Cover and Mulberry Silk Pillowcases, in Champagne, Beige and White.',
    primaryLabel: 'Discover Silk',
    primaryTo: '/products/silk-blend-duvet-cover',
    secondaryLabel: 'All New Arrivals',
    secondaryTo: '/shop?sort=newest',
  },
]

const SAMPLE_REVIEWS = [
  {
    id: 'review-1',
    enabled: true,
    name: 'Maya K.',
    location: 'Beirut',
    rating: 5,
    product: 'Signature Duvet Cover',
    text: 'The organic cotton is so soft and it feels light even on warm nights. The sage colour is beautiful in person.',
  },
  {
    id: 'review-2',
    enabled: true,
    name: 'Daniel R.',
    location: 'Dubai',
    rating: 5,
    product: 'Linen Bedding Set',
    text: 'I love how relaxed the linen looks. It got even softer after the first couple of washes.',
  },
  {
    id: 'review-3',
    enabled: true,
    name: 'Lina S.',
    location: 'Paris',
    rating: 4,
    product: 'Mulberry Silk Pillowcase',
    text: 'Smooth and lovely to sleep on. The champagne shade is subtle and elegant. I ordered a second one.',
  },
]

/** Shop by Color chips: `colorId` is the filter value; `collectionId` ('' = all products) is where the chip links. */
const COLOR_CHIPS = [
  { id: 'chip-white', colorId: 'white', name: 'White', hex: '#FFFFFF', collectionId: '', enabled: true },
  { id: 'chip-beige', colorId: 'beige', name: 'Soft Beige', hex: '#DDC9BA', collectionId: '', enabled: true },
  { id: 'chip-taupe', colorId: 'taupe', name: 'Warm Taupe', hex: '#B8AEA4', collectionId: '', enabled: true },
  { id: 'chip-gold', colorId: 'gold', name: 'Champagne', hex: '#C9AB78', collectionId: '', enabled: true },
  { id: 'chip-sage', colorId: 'sage', name: 'Forest Green', hex: '#4D644F', collectionId: '', enabled: true },
  { id: 'chip-black', colorId: 'black', name: 'Black', hex: '#000000', collectionId: '', enabled: true },
]

const FOOTER_COLUMNS = [
  {
    id: 'col-shop',
    title: 'Shop',
    links: [
      { id: 'f-duvets', to: '/collections/duvet-covers', label: 'Duvet Covers' },
      { id: 'f-pillows', to: '/collections/pillows', label: 'Pillows & Pillowcases' },
      { id: 'f-sets', to: '/collections/bedding-sets', label: 'Bedding Sets' },
      { id: 'f-builder', to: '/bedding-sets/builder', label: 'Build a Set' },
      { id: 'f-shop', to: '/shop', label: 'Shop All' },
    ],
  },
  {
    id: 'col-about',
    title: 'About',
    links: [
      { id: 'f-story', to: '/about', label: 'Our Story' },
      { id: 'f-materials', to: '/about#materials', label: 'Materials' },
      { id: 'f-care', to: '/help/care', label: 'Care Guide' },
    ],
  },
  {
    id: 'col-care',
    title: 'Customer Care',
    links: [
      { id: 'f-shipping', to: '/help/shipping-returns', label: 'Shipping & Returns' },
      { id: 'f-faq', to: '/about#faq', label: 'FAQ' },
      { id: 'f-contact', to: '/help/contact', label: 'Contact' },
      { id: 'f-account', to: '/account', label: 'My Account' },
    ],
  },
]

/**
 * About-page FAQ (Admin → FAQ). Stored with the rest of the About page content, so the FAQ needs no
 * table or content system of its own.
 *
 * Every published answer below describes how this website actually works, or points the customer at the
 * page that carries the live figures. Delivery times, delivery costs, cancellation and returns are
 * business commitments only the store owner can make, so those questions ship as unpublished drafts
 * with an empty answer: the Admin writes the answer and publishes it. An answer that is empty is never
 * shown to a customer, published or not.
 */
const FAQ_CATEGORIES = [
  { id: 'faq-orders', name: 'Orders & Payments', enabled: true },
  { id: 'faq-products', name: 'Products & Sizes', enabled: true },
  { id: 'faq-shipping', name: 'Shipping & Delivery', enabled: true },
  { id: 'faq-sets', name: 'Sets & Customization', enabled: true },
  { id: 'faq-support', name: 'Returns & Customer Support', enabled: true },
]

const FAQ_ITEMS = [
  // ── Orders & Payments ──
  {
    id: 'faq-place-order',
    categoryId: 'faq-orders',
    question: 'How can I place an order?',
    answer:
      'Choose the size, fabric and colour on any product page, add the piece to your cart, then open your cart and continue to checkout. Placing an order needs a FLONEA account — you can create one in a moment on the way through. Before you confirm, the checkout page shows the full total, including delivery.',
    published: true,
  },
  {
    id: 'faq-account-needed',
    categoryId: 'faq-orders',
    question: 'Do I need an account to order?',
    answer:
      'Browsing, your cart and your wishlist are open to everyone. An account is needed only to place an order, so that you can see the order and follow its progress afterwards. Signing in or registering takes a moment at checkout, and your cart is kept while you do it.',
    published: true,
  },
  {
    id: 'faq-payment-methods',
    categoryId: 'faq-orders',
    question: 'Which payment methods do you accept?',
    answer:
      'Cash on Delivery is the payment method offered at checkout today: you pay in cash when your order is handed to you, so no card details are entered or stored. The checkout page always lists the methods that are currently available, so it is the place to check before you confirm.',
    published: true,
  },
  {
    id: 'faq-order-status',
    categoryId: 'faq-orders',
    question: 'How can I follow my order?',
    answer:
      'Sign in and open My Account → Orders. Each order lists what you bought, the delivery details and the totals, and its status changes as we prepare and send it.',
    published: true,
  },
  {
    id: 'faq-change-cancel',
    categoryId: 'faq-orders',
    question: 'Can I change or cancel my order?',
    answer: '',
    published: false,
  },

  // ── Products & Sizes ──
  {
    id: 'faq-sizes',
    categoryId: 'faq-products',
    question: 'What sizes are available?',
    answer:
      'Every product page lists the sizes that piece comes in with its exact dimensions, and you can narrow the shop by size. Duvet covers follow your bed size, while pillows and pillowcases have their own sizes — so it is worth checking the measurements of the bed or pillow you are buying for.',
    published: true,
  },
  {
    id: 'faq-materials',
    categoryId: 'faq-products',
    question: 'What materials does FLONEA offer?',
    answer:
      'Our main fabrics are organic cotton, stonewashed linen, bamboo lyocell and mulberry silk; you can read about each one in Our fabrics further up this page. Every product page names the fabric that piece is made from and describes how it feels, and the shop can be filtered by material.',
    published: true,
  },
  {
    id: 'faq-sensitive-skin',
    categoryId: 'faq-products',
    question: 'Are your products suitable for sensitive skin?',
    answer:
      'We choose smooth, breathable fabrics and soft finishes with sensitive skin in mind, and we describe every fabric openly so you can judge for yourself. Everyone’s skin is different, though, and we make no medical claims: if you have a skin condition, please check the fabric details with your doctor.',
    published: true,
  },
  {
    id: 'faq-insert-included',
    categoryId: 'faq-products',
    question: 'Is a duvet insert included?',
    answer:
      'No — duvet covers and bedding sets include covers only. Pillows are included only where the product page says so, so the contents are always listed before you buy.',
    published: true,
  },
  {
    id: 'faq-care',
    categoryId: 'faq-products',
    question: 'How should I care for my bedding?',
    answer:
      'Each product page carries its own care notes, and our Care Guide covers washing, drying and looking after silk in more detail. Natural fabrics keep their softness longest with a gentle wash and a mild, fragrance-free detergent.',
    published: true,
  },

  // ── Shipping & Delivery ──
  {
    id: 'faq-countries',
    categoryId: 'faq-shipping',
    question: 'Which countries do you ship to?',
    answer:
      'The countries we deliver to are the ones listed in the country menu at checkout, and that list is always current. If you do not see yours, please contact us before ordering.',
    published: true,
  },
  {
    id: 'faq-delivery-time',
    categoryId: 'faq-shipping',
    question: 'How long does delivery take?',
    answer: '',
    published: false,
  },
  {
    id: 'faq-delivery-cost',
    categoryId: 'faq-shipping',
    question: 'How much does delivery cost?',
    answer: '',
    published: false,
  },

  // ── Sets & Customization ──
  {
    id: 'faq-sets-vs-items',
    categoryId: 'faq-sets',
    question: 'What is the difference between individual items and full sets?',
    answer:
      'An individual item is one piece — a duvet cover, a pillow or a pillowcase — in the size, fabric and colour you choose. A ready-made bedding set is a fixed combination of pieces sold together at a single price, which can work out lower than buying the same pieces separately. Each set’s page lists exactly what it contains.',
    published: true,
  },
  {
    id: 'faq-build-a-set',
    categoryId: 'faq-sets',
    question: 'How does Build a Set work?',
    answer:
      'Build a Set pairs pillows and pillowcases with a duvet cover in one go. Choose a pillow product first — with its own size, fabric, colour and quantity — then a duvet cover for your bed. The pieces are added to your cart as one custom set and priced at the normal catalogue price of each piece.',
    published: true,
  },
  {
    id: 'faq-mix-fabrics',
    categoryId: 'faq-sets',
    question: 'Can I mix fabrics and colours in one set?',
    answer:
      'Yes. In Build a Set every piece keeps its own size, fabric and colour, so nothing has to match — a linen duvet cover with silk pillowcases is a perfectly ordinary order. Ready-made sets are fixed combinations, shown on their own product pages.',
    published: true,
  },

  // ── Returns & Customer Support ──
  {
    id: 'faq-contact-support',
    categoryId: 'faq-support',
    question: 'How can I contact customer support?',
    answer: 'You will find our contact details and our studio hours on the Contact page, and they are repeated in the footer of every page.',
    published: true,
  },
  {
    id: 'faq-returns',
    categoryId: 'faq-support',
    question: 'Can I return or exchange an item?',
    answer: '',
    published: false,
  },
]

export const DEFAULT_CONTENT = {
  announcement: { enabled: true, items: ANNOUNCEMENTS },
  navigation: { links: NAV_LINKS, showBuildSet: true, buildSetLabel: 'Build a Set' },
  home: {
    // `mode`: 'slideshow' or 'video' (lib/heroMode.js). Existing saves without it show the slideshow.
    hero: { enabled: true, mode: 'slideshow', video: { src: '', name: '', type: '', bytes: 0, sha256: '', uploadedAt: '' }, slides: HERO_SLIDES },
    categories: {
      enabled: true,
      heading: 'Shop by Category',
      subheading: 'Find your perfect comfort.',
      cards: [
        { id: 'card-duvets', collectionId: 'duvet-covers', name: 'Duvet Covers', blurb: 'Soft & breathable', image: 'duvetSage1', enabled: true },
        { id: 'card-pillows', collectionId: 'pillows', name: 'Pillows', blurb: 'Supportive & gentle', image: 'pillowPair', enabled: true },
        { id: 'card-sets', collectionId: 'bedding-sets', name: 'Bedding Sets', blurb: 'Complete your sleep space', image: 'duvetWhite3', enabled: true },
      ],
    },
    /**
     * Popular Collections tabs. Which products appear is set by the product flags (Best Seller /
     * New Arrival / Featured); `order` lists product ids in display order (unlisted products follow
     * in catalog order).
     */
    popular: {
      enabled: true,
      heading: 'Popular Collections',
      limit: 4,
      tabs: [
        { id: 'best', label: 'Best Sellers', flag: 'bestSeller', link: '/shop', enabled: true, order: [] },
        { id: 'new', label: 'New Arrivals', flag: 'isNew', link: '/shop?sort=newest', enabled: true, order: [] },
        { id: 'featured', label: 'Featured', flag: 'featured', link: '/shop', enabled: true, order: [] },
      ],
    },
    materials: {
      enabled: true,
      heading1: 'Thoughtfully Selected Materials',
      heading2: 'for Sensitive Skin',
      image: 'creamLinen',
      benefits: [
        { id: 'benefit-fibres', icon: 'Leaf', title: 'Natural Fibres', text: 'Cotton, linen, bamboo lyocell and silk — selected for softness.' },
        { id: 'benefit-breathable', icon: 'Wind', title: 'Breathable & Cool', text: 'Fabrics that let air move, for more comfortable nights.' },
        { id: 'benefit-skin', icon: 'Feather', title: 'Chosen for Sensitive Skin', text: 'Smooth weaves and soft finishes, picked with sensitive skin in mind.' },
        { id: 'benefit-care', icon: 'WashingMachine', title: 'Easy Care, Long Lasting', text: 'Pre-washed fabrics that soften further with every wash.' },
      ],
    },
    colors: { enabled: true, heading: 'Shop by Color', linkLabel: 'View All Colors', chips: COLOR_CHIPS },
    builder: {
      enabled: true,
      eyebrow: 'Bedding Set Builder',
      heading: 'Create Your Perfect Set',
      text: 'Choose a Pillows & Pillowcases product, then a duvet cover — each in its own size, fabric and colour — and add them to your cart as one custom set. Or shop individual items on their own.',
      bullets: ['Pillows and a duvet cover, chosen together', 'Each piece in its own size, material & colour', 'Added to your cart as one set'],
      buttonLabel: 'Start Building',
      image: 'duvetSage2',
    },
    story: {
      enabled: true,
      heading1: 'Better Materials.',
      heading2: 'Softer on Skin. Calmer Sleep.',
      text: 'Every FLONEA piece starts with the fabric. We choose smooth, breathable weaves — organic cotton, stonewashed linen, bamboo lyocell and mulberry silk — and finish them softly, so your bed feels calm from the very first night.',
      image: 'sleeping',
      imageAlt: 'Woman resting on soft neutral pillows',
      buttonLabel: 'Learn More',
      buttonTo: '/about',
    },
    testimonials: { enabled: true, heading: 'Kind Words', note: 'Sample reviews shown for demonstration purposes.', items: SAMPLE_REVIEWS },
    newsletter: {
      enabled: true,
      heading: 'Rest well, hear first.',
      text: 'Join the FLONEA newsletter for new collections, fabric care tips and early access to quiet offers.',
      buttonLabel: 'Subscribe',
    },
  },
  footer: {
    tagline: 'Skin friendly bedding & pillow collection.',
    showContact: true,
    columns: FOOTER_COLUMNS,
    newsletterHeading: 'Join our newsletter',
    newsletterText: 'New collections, care tips and quiet offers — never more than twice a month.',
    bottomNote: 'All rights reserved.',
  },
  about: {
    heroEyebrow: 'Our story',
    heroTitle: 'Bedding that begins with how it feels.',
    heroImage: 'heroRoom',
    introHeading: 'Soft luxury, natural comfort.',
    introParagraphs: [
      'FLONEA was created around a simple idea: the things that touch your skin for eight hours a night deserve careful thought. We design duvet covers, pillowcases, pillows and complete bedding sets in a small number of well-chosen fabrics, and we keep everything else quiet and considered.',
      'We are especially mindful of people with sensitive skin. That doesn’t mean making medical promises — everyone’s skin is different — it means choosing smooth, breathable materials, soft finishes and clear fabric information, so you can decide what feels right for you.',
    ],
    philosophyEyebrow: 'Design philosophy',
    philosophyHeading: 'Fewer, better things.',
    philosophyImage: 'foldedLinen',
    principles: [
      { id: 'pr-fabric', title: 'Fabric first', text: 'Every design starts with how a fabric feels against skin. We favour smooth, breathable weaves and soft, pre-washed finishes.' },
      { id: 'pr-quiet', title: 'Quiet design', text: 'A restrained palette — white, beige, taupe, champagne and forest green — so your bedroom feels calm and pieces mix easily.' },
      { id: 'pr-last', title: 'Made to last', text: 'Considered construction: hidden closures, corner ties and fabrics that soften with every wash rather than wearing out.' },
    ],
    approachEyebrow: 'Our approach to comfort',
    approachHeading: 'Care in every detail.',
    approachText:
      'From the first stitch to the final touch, every piece is designed for how you actually sleep: covers that stay in place, pillowcases that close neatly, sets matched in size and colour, and care guidance that keeps natural fabrics soft for years.',
    approachImage: 'sleeping',
    // The FAQ shown at the bottom of the About page (/about#faq), managed in Admin → FAQ.
    faq: {
      enabled: true,
      heading: 'Frequently Asked Questions',
      intro: 'A few things customers ask us most often — about our fabrics and sizes, building a set, and ordering.',
      groupByCategory: true,
      categories: FAQ_CATEGORIES,
      items: FAQ_ITEMS,
    },
  },
}

/** Icons available for the homepage benefit tiles (lucide icon names). */
export const BENEFIT_ICON_NAMES = ['Leaf', 'Wind', 'Feather', 'WashingMachine', 'Sparkles', 'Heart', 'Moon', 'Sun']

/**
 * Help & policy pages. Sections marked `generated` are written from live store settings
 * (shipping prices, contact details) by lib/helpContent.js, so they never go stale.
 */
export const HELP_PAGES = {
  'shipping-returns': {
    title: 'Shipping & Returns',
    intro: 'Our delivery options, and what to do if you would like to return or exchange an item.',
    sections: [
      ['Delivery', { generated: 'shipping' }],
      ['Returns and exchanges', 'To ask about returning or exchanging an item, please contact us with your order number before sending anything back.'],
    ],
  },
  faq: {
    title: 'Frequently Asked Questions',
    intro: 'Quick answers to common questions.',
    sections: [
      ['Which material should I choose?', 'Organic cotton is a breathable everyday classic, linen is relaxed and textured, bamboo lyocell feels cool and silky, and sateen has a soft sheen. Every product page describes each fabric.'],
      ['How do bedding set sizes work?', 'Duvet covers follow your bed size. Pillowcases in sets are Standard for Single to Queen beds and King for King and Super King beds.'],
      ['Is the duvet insert included?', 'No — duvet covers and bedding sets include covers only. Pillows are included only where stated (e.g. the Complete Sleep Set).'],
      ['Are your products suitable for sensitive skin?', 'We choose smooth, breathable fabrics with sensitive skin in mind, but everyone is different. If you have a skin condition, please check fabric details with your doctor.'],
    ],
  },
  care: {
    title: 'Care Guide',
    intro: 'A little care keeps natural fabrics soft for years.',
    sections: [
      ['Washing', 'Wash at 30–40°C on a gentle cycle with a mild, fragrance-free detergent. Wash darker colours separately the first few times.'],
      ['Drying', 'Tumble dry on low or line dry in the shade. Remove linen while slightly damp for the softest finish.'],
      ['Silk', 'Hand wash or use a silk cycle in a laundry bag with a pH-neutral detergent. Do not tumble dry.'],
    ],
  },
  contact: {
    title: 'Contact Us',
    intro: 'We would love to hear from you.',
    sections: [
      ['Customer care', { generated: 'contact' }],
      ['Studio hours', { generated: 'hours' }],
    ],
  },
  privacy: {
    title: 'Privacy Policy',
    intro: 'What this website stores, and what it is used for.',
    sections: [
      ['Orders', 'When you place an order, we store your name, email address, phone number, delivery address, the items you ordered and any notes you add. We use them to prepare and deliver your order and to contact you about it.'],
      ['Accounts', 'If you create an account, we store your name and email address, and the phone number and delivery address you save to it. Signing in is handled by our account provider, Supabase.'],
      ['Personalised designs', 'When you personalise an item, your instructions and the product photo are sent to an external AI image service (Cloudflare or Google) to create the preview. When you approve a design, we store the design, its preview and your instructions so that the item can be made.'],
      ['Newsletter', 'If you subscribe to the newsletter, we store your email address.'],
      ['In your browser', 'Your cart, your wishlist, your sign-in session and the keys to your personalised designs are kept in your own browser.'],
      ['Payment details', 'This website does not ask for or store card details.'],
      ['Questions', 'To ask about the information we hold about you, please use the details on the Contact page.'],
    ],
  },
  terms: {
    title: 'Terms & Conditions',
    intro: 'How ordering on this website works.',
    sections: [
      ['Orders', 'When you select “Place Order” you are placing a real order. The checkout page shows the full total, including delivery, before you confirm. Prices and stock are checked again when the order is placed.'],
      ['Payment', 'You pay using one of the methods shown at checkout. No payment is taken online.'],
      ['Personalised items', 'The preview is an artistic impression of your design, not an exact manufacturing proof. We produce the item from the written design details.'],
      ['Reviews and ratings', 'Reviews and ratings labelled as samples are examples, not feedback from customers.'],
    ],
  },
}

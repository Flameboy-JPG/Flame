// Everyday words anyone over ten knows. A category's words are never near-synonyms of
// each other, because the spy picks theirs out of eight from the same category.
// Capitalised, so a word is never a lowercase field name inside a view.

export const WORDS: Record<string, readonly string[]> = {
  Food: [
    "Pizza", "Burger", "Pasta", "Sandwich", "Pancake", "Cereal", "Soup", "Salad", "Cheese", "Bread",
    "Rice", "Egg", "Banana", "Apple", "Orange", "Grapes", "Strawberry", "Carrot", "Potato", "Tomato",
    "Popcorn", "Cookie", "Ice cream", "Chocolate", "Taco", "Noodles", "Pickle", "Watermelon",
  ],
  Animals: [
    "Dog", "Cat", "Horse", "Cow", "Pig", "Sheep", "Chicken", "Duck", "Rabbit", "Mouse",
    "Elephant", "Giraffe", "Lion", "Tiger", "Bear", "Monkey", "Zebra", "Dolphin", "Whale", "Shark",
    "Penguin", "Eagle", "Owl", "Frog", "Snake", "Turtle", "Butterfly", "Spider",
  ],
  Places: [
    "Library", "Hospital", "Airport", "Beach", "Park", "Zoo", "Museum", "Restaurant", "Supermarket", "Bakery",
    "Farm", "Forest", "Desert", "Mountain", "Island", "Castle", "Bridge", "Playground", "Cinema", "Stadium",
    "Bank", "Campsite", "Aquarium", "Lighthouse", "Volcano", "Train station",
  ],
  Jobs: [
    "Teacher", "Doctor", "Nurse", "Chef", "Farmer", "Pilot", "Firefighter", "Police officer", "Dentist", "Plumber",
    "Electrician", "Carpenter", "Baker", "Mechanic", "Artist", "Singer", "Actor", "Scientist", "Astronaut", "Lawyer",
    "Librarian", "Mail carrier", "Cashier", "Barber", "Builder", "Journalist", "Lifeguard",
  ],
  Sports: [
    "Soccer", "Basketball", "Baseball", "Tennis", "Golf", "Swimming", "Volleyball", "Hockey", "Boxing", "Gymnastics",
    "Cycling", "Skiing", "Surfing", "Skateboarding", "Rugby", "Cricket", "Badminton", "Bowling", "Archery", "Karate",
    "Wrestling", "Rowing", "Table tennis", "Running", "Snowboarding", "Climbing", "Fencing",
  ],
  "Things at school": [
    "Pencil", "Eraser", "Notebook", "Backpack", "Ruler", "Scissors", "Glue", "Textbook", "Homework", "Desk",
    "Chalkboard", "Locker", "Calculator", "Marker", "Stapler", "Test", "Recess", "Cafeteria", "Lunchbox", "Bell",
    "Globe", "Crayon", "Folder", "Sharpener", "Highlighter", "Projector",
  ],
  "At home": [
    "Sofa", "Bed", "Table", "Chair", "Fridge", "Oven", "Microwave", "Television", "Lamp", "Curtain",
    "Carpet", "Mirror", "Bookshelf", "Pillow", "Blanket", "Bathtub", "Sink", "Shower", "Toaster", "Kettle",
    "Clock", "Doorbell", "Vacuum cleaner", "Washing machine", "Window", "Staircase", "Fireplace",
  ],
  Weather: [
    "Rain", "Snow", "Sunshine", "Wind", "Thunder", "Lightning", "Fog", "Cloud", "Rainbow", "Storm",
    "Hail", "Tornado", "Hurricane", "Drizzle", "Frost", "Heatwave", "Blizzard", "Puddle", "Flood", "Drought",
    "Icicle", "Forecast", "Snowflake", "Thermometer", "Humidity",
  ],
  Instruments: [
    "Piano", "Guitar", "Violin", "Drums", "Flute", "Trumpet", "Saxophone", "Clarinet", "Cello", "Harp",
    "Trombone", "Tuba", "Xylophone", "Banjo", "Accordion", "Harmonica", "Ukulele", "Tambourine", "Triangle", "Bagpipes",
    "Recorder", "Oboe", "Cymbals", "Maracas", "Bongos", "Organ", "Bugle",
  ],
  Vehicles: [
    "Car", "Bus", "Truck", "Bicycle", "Motorcycle", "Train", "Airplane", "Helicopter", "Boat", "Submarine",
    "Rocket", "Scooter", "Tractor", "Ambulance", "Taxi", "Tram", "Van", "Canoe", "Hot air balloon", "Fire truck",
    "Ferry", "Hovercraft", "Bulldozer", "Snowmobile", "Unicycle", "Wagon", "Sled",
  ],
  Clothes: [
    "Shirt", "Jeans", "Dress", "Skirt", "Jacket", "Sweater", "Hoodie", "Socks", "Boots", "Sandals",
    "Sneakers", "Hat", "Scarf", "Gloves", "Mittens", "Belt", "Tie", "Pajamas", "Shorts", "Swimsuit",
    "Raincoat", "Apron", "Vest", "Uniform", "Costume", "Sunglasses",
  ],
  Hobbies: [
    "Reading", "Drawing", "Painting", "Photography", "Gardening", "Cooking", "Baking", "Knitting", "Sewing", "Fishing",
    "Camping", "Hiking", "Dancing", "Singing", "Chess", "Puzzles", "Stamp collecting", "Video games", "Board games", "Origami",
    "Pottery", "Birdwatching", "Woodworking", "Magic tricks", "Karaoke", "Writing", "Stargazing", "Scrapbooking",
  ],
};

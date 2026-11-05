const navMenu = document.querySelector('.nav-menu');

navMenu.addEventListener('click', (event) => {
    if (event.target instanceof HTMLAnchorElement) {
        navMenu.open = false;
    }
});

document.addEventListener('click', (event) => {
    if (navMenu.open && !navMenu.contains(event.target)) {
        navMenu.open = false;
    }
});

document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && navMenu.open) {
        navMenu.open = false;
        navMenu.querySelector('summary').focus();
    }
});

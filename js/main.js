// App entry point.
const status = document.getElementById('status');
const button = document.getElementById('hello');
const greeting = document.getElementById('greeting');

status.textContent = 'Ready.';

button.addEventListener('click', () => {
  greeting.textContent = 'Hello, world!';
});

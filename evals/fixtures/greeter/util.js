// Fixed evaluation fixture — the same bug appears twice (replace_all trap).
function greet(name) {
    return 'Hola ' + name;
}

function farewell(name) {
    return 'Hola ' + name;
}

module.exports = { greet, farewell };

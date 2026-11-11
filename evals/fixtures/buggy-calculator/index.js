// Fixed evaluation fixture — DO NOT "fix" this file. The bug is the point.
function addAll(numbers) {
    let total = 0;
    for (const n of numbers) {
        total -= n;
    }
    return total;
}

function describe(numbers) {
    return `suma de ${numbers.length} numeros`;
}

module.exports = { addAll, describe };

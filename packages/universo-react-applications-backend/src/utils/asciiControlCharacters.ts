const isAsciiControlCharacter = (character: string): boolean => {
    const code = character.charCodeAt(0)
    return code <= 0x1f || code === 0x7f
}

export const containsAsciiControlCharacters = (value: string): boolean => {
    for (let index = 0; index < value.length; index += 1) {
        if (isAsciiControlCharacter(value[index]!)) return true
    }
    return false
}

export const replaceAsciiControlCharacters = (value: string, replacement: string): string => {
    let sanitized = ''
    for (const character of value) sanitized += isAsciiControlCharacter(character) ? replacement : character
    return sanitized
}

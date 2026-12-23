// One error type for every "the customer asked for something we must refuse" case.
// `code` is for programs (the agent, tests); `message` is for humans.
export class CommerceError extends Error {
  constructor(code, message, status = 400) {
    super(message);
    this.code = code;
    this.status = status;
  }
}

require('dotenv').config();
const { REST, Routes, SlashCommandBuilder } = require('discord.js');

const commands = [
    // 1. LOGIN
    new SlashCommandBuilder()
        .setName('login')
        .setDescription('Enter the daily password to access the server.')
        .addStringOption(option => option.setName('password').setDescription('The daily password').setRequired(true)),
        // 10. MEETING REMINDER
    new SlashCommandBuilder()
        .setName('meeting')
        .setDescription('Schedule a meeting and remind the team until they acknowledge.')
        .addStringOption(o => o.setName('time').setDescription('E.g., 3:00 PM or In 30 mins').setRequired(true))
        .addStringOption(o => o.setName('topic').setDescription('What is the meeting about?').setRequired(true)),

        // 12. COMPLETE TASK
    new SlashCommandBuilder()
        .setName('complete')
        .setDescription('Mark a specific task as completed.')
        .addIntegerOption(o => o.setName('task_id').setDescription('The ID number of the task').setRequired(true)),


    // 11. CANCEL MEETING
    new SlashCommandBuilder()
        .setName('cancel_meeting')
        .setDescription('Cancel the active meeting and stop all reminders.'),
        
    // 2. CHECK HOURS
    new SlashCommandBuilder()
        .setName('check_hours')
        .setDescription('Check the logged hours for a specific employee today.')
        .addUserOption(option => option.setName('employee').setDescription('Select the employee').setRequired(true)),

    // 3. ATTENDANCE REPORT
    new SlashCommandBuilder()
        .setName('attendance_report')
        .setDescription('Generate a PDF attendance sheet for today.'),

    // 4. STANDUP (Upgraded)
    new SlashCommandBuilder()
        .setName('standup')
        .setDescription('Submit your daily 5-point standup report.')
        .addStringOption(o => o.setName('yesterday').setDescription('What was completed yesterday?').setRequired(true))
        .addStringOption(o => o.setName('today').setDescription('What is the primary goal for today?').setRequired(true))
        .addStringOption(o => o.setName('blockers').setDescription('Any technical or workflow blockers?').setRequired(true))
        .addStringOption(o => o.setName('eta').setDescription('What is the ETA for your current task?').setRequired(true))
        .addStringOption(o => o.setName('notes').setDescription('Any extra notes or client updates?').setRequired(true)),

    // 5. ASSIGN TASK
    new SlashCommandBuilder()
        .setName('assign')
        .setDescription('Assign a task to a team member.')
        .addUserOption(o => o.setName('employee').setDescription('Who gets this task?').setRequired(true))
        .addStringOption(o => o.setName('task').setDescription('Describe the task').setRequired(true)),

    // 6. VIEW TASKS
    new SlashCommandBuilder()
        .setName('tasks')
        .setDescription('View your assigned tasks.'),

    // 7. LEAVE REQUEST
    new SlashCommandBuilder()
        .setName('leave')
        .setDescription('Request a leave of absence for today.')
        .addStringOption(o => o.setName('reason').setDescription('Reason for leave').setRequired(true)),

    // 8. POMODORO
    new SlashCommandBuilder()
        .setName('pomodoro')
        .setDescription('Start a 25-minute focus timer.'),

    // 9. LINKS
    new SlashCommandBuilder()
        .setName('links')
        .setDescription('Get important company links.')

].map(command => command.toJSON());

const rest = new REST({ version: '10' }).setToken(process.env.BOT_TOKEN);

(async () => {
    try {
        console.log('Started refreshing application (/) commands.');
        await rest.put(
            Routes.applicationGuildCommands(process.env.CLIENT_ID, process.env.GUILD_ID),
            { body: commands },
        );
        console.log('Successfully reloaded application (/) commands.');
    } catch (error) {
        console.error(error);
    }
})();